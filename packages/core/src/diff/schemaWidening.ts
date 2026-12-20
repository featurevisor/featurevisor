import {
  branchesOf,
  compiledMutations,
  forEachSchemaChild,
  hasOwn,
  isChoiceList,
  isSchemaNode,
  resolveSchemaNode,
  variantsOf,
  type SchemaNode,
} from "../schemaNodes";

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

const ANY = "any";
const REJECTED = "rejected";
const PRIMITIVE = "primitive";
type Rule = Node | typeof ANY | typeof REJECTED | typeof PRIMITIVE;

/** What an object schema does with the value of a key it does not list. */
function otherKeysRule(node: Node): Rule {
  if (node.additionalProperties === true) return ANY;
  if (isSchemaNode(node.additionalProperties)) return node.additionalProperties;
  // Without `properties` or `additionalProperties`, an object is flat.
  return isSchemaNode(node.properties) ? REJECTED : PRIMITIVE;
}

/** What an object schema does with a key's value. */
function ruleFor(node: Node, key: string): Rule {
  const properties = node.properties;
  if (isSchemaNode(properties) && hasOwn(properties, key)) {
    return isSchemaNode(properties[key]) ? properties[key] : ANY;
  }
  return otherKeysRule(node);
}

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
    if (!Object.prototype.hasOwnProperty.call(beforeProperties, key)) keys.push(key);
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

/** The values a schema lists, as its `const` or `enum`, or undefined for one that lists none. */
function listedValues(node: Node): unknown[] | undefined {
  if ("const" in node) return [node.const];
  return Array.isArray(node.enum) ? node.enum : undefined;
}

/** Whether a value is of a schema's type, so it could match. */
function isOfType(value: unknown, type: unknown): boolean {
  if (type === "integer") return Number.isInteger(value);
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isSchemaNode(value);
  return typeof value === type;
}

/** Whether a schema could take a value that counts as empty: `null`, or a text of white space. */
function takesEmpty(node: unknown, schemas: Record<string, unknown>): boolean {
  const rules = resolveSchemaNode(node, schemas);
  if (!rules || Array.isArray(rules.oneOf)) return true;
  const isEmpty = (value: unknown) =>
    value === null || (typeof value === "string" && value.trim() === "");
  const listed = listedValues(rules);
  return listed ? listed.some(isEmpty) : rules.type === undefined || rules.type === "string";
}

/**
 * Whether a schema is one object, nullable or not, which reads as missing where
 * it holds no value, as a group of a form nobody filled in does.
 */
function isGroup(node: unknown, schemas: Record<string, unknown>, depth = 0): boolean {
  const rules = resolveSchemaNode(node, schemas);
  if (!rules || depth > DEEPEST) return false;
  if (!Array.isArray(rules.oneOf)) return rules.type === "object";
  const others = rules.oneOf.filter((branch) => resolveSchemaNode(branch, schemas)?.const !== null);
  return others.length === 1 && isGroup(others[0], schemas, depth + 1);
}

/** Limits that come in pairs, of which one value fits both or neither. */
const RANGES = [
  ["minimum", "maximum"],
  ["minLength", "maxLength"],
  ["minItems", "maxItems"],
];

/** More schemas inside one another than any two branches need to be told apart. */
const DEEPEST = 8;

/**
 * Whether no value can match both of two branches, by their types, the values
 * they list, their limits and the keys they require. Anything else, such as
 * two patterns, could meet, so it counts as an overlap.
 */
function neverMeet(
  first: unknown,
  second: unknown,
  schemas: Record<string, unknown>,
  depth = 0,
): boolean {
  if (depth > DEEPEST) return false;
  const [one, other] = [first, second].map((each) => resolveSchemaNode(each, schemas));
  // One that leads nowhere known could meet anything but the `null` written beside it to make it
  // nullable.
  if (!one || !other)
    return Boolean(listedValues(one ?? other ?? {})?.every((value) => value === null));
  for (const [each, beside] of [
    [one, other],
    [other, one],
  ])
    if (Array.isArray(each.oneOf))
      return each.oneOf.every((branch) => neverMeet(branch, beside, schemas, depth + 1));
  const types = [one.type, other.type];
  const isNumber = (type: unknown) => type === "integer" || type === "number";
  if (
    types.every((type) => typeof type === "string") &&
    types[0] !== types[1] &&
    !types.every(isNumber)
  )
    return true;
  // No mutation changes a type, and any other rule can be another under its conditions.
  if ([one, other].some((each) => Array.isArray(each.mutations) && each.mutations.length > 0))
    return false;
  const [values, others] = [listedValues(one), listedValues(other)];
  if (values && others) {
    const known = new Set(values.map(show));
    return !others.some((value) => known.has(show(value)));
  }
  const listed = values || others;
  const beside = values ? other : one;
  if (listed && typeof beside.type === "string")
    return !listed.some((value) => isOfType(value, beside.type));
  for (const [each, next] of [
    [one, other],
    [other, one],
  ]) {
    for (const [lower, upper] of RANGES)
      if (Number(each[upper] ?? NaN) < Number(next[lower] ?? NaN)) return true;
    if (each.type !== "object" || !Array.isArray(each.required)) continue;
    for (const key of each.required as string[]) {
      const own = ruleFor(each, key);
      // A field that does not apply is never required.
      if (isSchemaNode(own) && own.excluded === true) continue;
      const rule = ruleFor(next, key);
      if (rule === REJECTED) return true;
      if (!isSchemaNode(own) || !isSchemaNode(rule)) continue;
      // An empty value is one for the branch that takes it, and none where it counts as missing.
      const mayBeLeftOut = !(next.required as string[] | undefined)?.includes(key);
      if (mayBeLeftOut && rule.blank === "absent" && takesEmpty(own, schemas)) continue;
      if (neverMeet(own, rule, schemas, depth + 1)) return true;
    }
  }
  return false;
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
function variantsByValue(node: Node): Map<unknown, unknown> | undefined {
  const variants = variantsOf(node, {});
  if (!variants) return undefined;
  const objects = branchesOf(node, {});
  return new Map(variants.branches.map(({ value }, index) => [value, objects[index]]));
}

/** A variant's constant as a reason names it: a word as it is, and a text that reads as another type in quotes. */
function variantName(value: unknown): string {
  return typeof value === "string" && /^(-?[\d.]+|true|false)$/.test(value)
    ? show(value)
    : String(value);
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
  // Empty input can pass where it failed a length, or fail where it met a requirement, so either is listed.
  for (const [keyword, now, was] of [
    ["blank", "an empty value as missing", "an empty value like any other"],
    ["trim", "text without the white space around it", "text as given"],
  ] as const)
    if (before[keyword] !== after[keyword])
      reasons.push(`${label(path)} reads ${after[keyword] ? now : was}`);

  // Variants are weighed one by one, each with the fields they share, by what tells them apart.
  const wasVariants = variantsByValue(before);
  const nowVariants = variantsByValue(after);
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
  if (beforeBranches || afterBranches) {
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

/** The keywords generated types are written from. Limits, patterns, formats and wording are not. */
const TYPED_KEYWORDS = [
  "type",
  "const",
  "enum",
  "oneOf",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "schema",
  "excluded",
];

/** The keyword an operation's path writes, or undefined for one that writes whole nodes. */
function keywordOf(path: ReadonlyArray<unknown>): string | undefined {
  let inside = false;
  for (const part of path) {
    if (inside) {
      inside = false;
      continue;
    }
    if (part === "properties" || part === "oneOf") inside = true;
    else if (part !== "items" && part !== "additionalProperties") return String(part);
  }
  return undefined;
}

/**
 * What of a node its generated type is written from: its typed keywords, at
 * every depth, and its mutations' operations on them, whatever their
 * conditions, since a type widens with every mutation that could match.
 */
function typeShape(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(typeShape);
  if (!isSchemaNode(node)) return node;
  const shape: Node = {};
  for (const key of Object.keys(node).sort()) {
    const value = node[key];
    if (key === "mutations") {
      const operations = (compiledMutations(value) as unknown[])
        .flatMap((mutation) =>
          isSchemaNode(mutation) && Array.isArray(mutation.operations) ? mutation.operations : [],
        )
        .filter((operation): operation is Node => {
          if (!isSchemaNode(operation) || !Array.isArray(operation.path)) return false;
          const keyword = keywordOf(operation.path);
          return keyword === undefined || TYPED_KEYWORDS.includes(keyword);
        })
        .map(({ op, path, value: written }) => ({ op, path, value: typeShape(written) }));
      if (operations.length > 0) shape.mutations = operations;
    } else if (key === "properties" && isSchemaNode(value))
      shape.properties = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, typeShape(child)]),
      );
    else if (key === "required" && Array.isArray(value)) shape.required = [...value].sort();
    else if (TYPED_KEYWORDS.includes(key)) shape[key] = typeShape(value);
  }
  return shape;
}

/**
 * Whether a change to a delivered schema can change the types generated from
 * it: a choice, a required field, a variant or a shape, rather than a limit, a
 * pattern, a format or an issue, which no type holds.
 */
export function changesTypes(before: unknown, after: unknown): boolean {
  return JSON.stringify(typeShape(before)) !== JSON.stringify(typeShape(after));
}
