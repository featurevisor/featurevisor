import { READ_KEYWORDS } from "@featurevisor/schemas/internal";

import { resolveForEnvironment, type InheritConfig } from "../builder/environments";
import { compileConditionPath } from "../datasource/conditions";
import { visitConditionLocations } from "../datasource/conditionLocations";
import { hasOwn, isSchemaNode, type SchemaNode } from "../schemaNodes";
import { forEachSchemaRead } from "../schemaReads";
import { label, show } from "./schemaWidening";

type Node = SchemaNode;

/** One side of a comparison: its global variables and features, as authored with built conditions. */
export interface ReadSide {
  variable(key: string): Node | undefined;
  feature(key: string): Node | undefined;
}

/** How a limit bounds a value: a keyword's own way, or an issue's comparison as the keyword it works like. */
type Limit = "lower" | "upper" | "choices";

const LIMITS: Record<string, Limit> = {
  ...Object.fromEntries(READ_KEYWORDS.map((keyword) => [keyword, "upper" as Limit])),
  minimum: "lower",
  exclusiveMinimum: "lower",
  minLength: "lower",
  minItems: "lower",
  enum: "choices",
};

/** What an issue's comparison allows, since the issue reports where it matches. */
const ALLOWED_BY: Record<string, Limit> = {
  greaterThan: "upper",
  greaterThanOrEquals: "upper",
  lessThan: "lower",
  lessThanOrEquals: "lower",
  notIn: "choices",
};

/** A place in a schema that reads a variable. Without a `limit`, what a change does there cannot be weighed. */
interface Use {
  at: string;
  source: Node;
  limit?: Limit;
  /** The read is a table, and the value an entry of it. */
  table?: boolean;
  /** What the place does without a value: `fail`, `skip`, or use another. */
  ifMissing: unknown;
  /** The place is an `enum`, whose values generated types list. */
  typed?: boolean;
}

/** Where a path of a delivered schema leads, as reasons write it: its fields, and the entry by its key. */
function placeOf(root: unknown, path: ReadonlyArray<string | number>): string {
  const fields: string[] = [];
  let node = root as Node;
  for (let index = 0; index < path.length; index++) {
    const part = path[index];
    const next = (node as Record<string | number, unknown>)?.[part] as Node;
    if (part === "properties") {
      fields.push(String(path[++index]));
      node = next?.[path[index]] as Node;
    } else if (part === "items" || part === "additionalProperties") {
      fields.push(part === "items" ? "[]" : "*");
      node = next;
    } else if (part === "oneOf") {
      fields.push(`oneOf[${path[++index]}]`);
      node = next?.[path[index]] as Node;
    } else if (part === "mutations" || part === "issues") {
      const entry = next?.[path[index + 1]] as Node | undefined;
      return `${label(fields, part)} ${show(entry?.key)}`;
    } else return label(fields, String(part));
  }
  return label(fields);
}

/** Every variable a delivered schema reads to decide whether a value passes. */
function usesOf(root: unknown): Use[] {
  const uses: Use[] = [];
  forEachSchemaRead(root, ({ holder, read, path }) => {
    // A default and a message's params never decide it.
    if (!hasOwn(LIMITS, holder)) return;
    const { lookup, key, ifMissing } = read as Node;
    const at = placeOf(root, path);
    const add = (source: unknown, more: Partial<Use>) => {
      if (isSchemaNode(source) && typeof source.variable === "string")
        uses.push({
          at,
          source,
          ifMissing,
          ...(holder === "enum" ? { typed: true } : {}),
          ...more,
        });
    };
    if (!isSchemaNode(lookup)) add(read, { limit: LIMITS[holder] });
    else {
      if (!isSchemaNode(lookup.table)) add(lookup, { limit: LIMITS[holder], table: true });
      // Another key is another entry, which cannot be weighed.
      add(key, {});
    }
  });
  visitConditionLocations("schema", root, (_location, conditions, path) => {
    const at = placeOf(root, path as (string | number)[]);
    const isIssue = path.lastIndexOf("issues") > path.lastIndexOf("mutations");
    const visit = (condition: unknown, weighed: boolean): void => {
      if (Array.isArray(condition)) return condition.forEach((each) => visit(each, weighed));
      if (!isSchemaNode(condition)) return;
      if (condition.and || condition.or) return visit(condition.and || condition.or, weighed);
      if (condition.not) return visit(condition.not, false);
      if (typeof condition.variable === "string")
        uses.push({ at, source: condition, ifMissing: "skip" });
      const other = condition.valueFrom;
      if (!isSchemaNode(other) || typeof other.variable !== "string") return;
      const limit =
        weighed && typeof condition.input === "string"
          ? ALLOWED_BY[String(condition.operator)]
          : undefined;
      // A comparison without its other side does not match, and a negative one does.
      const ifMissing = condition.operator === "notIn" ? "fail" : "skip";
      uses.push({ at, source: other, limit, ifMissing });
    };
    visit(conditions, isIssue);
  });
  return uses;
}

/** One place a variable gets its value, and for whom. */
interface Given {
  /** Where it is written, such as `override "nl"`, or nothing for the default. */
  by: string;
  who: unknown;
  value: unknown;
  /** It changes a part of another value, so it has none of its own. */
  partly?: boolean;
}

/** Everything that decides a variable's value in an environment, in order. */
function givenBy(
  source: Node,
  side: ReadSide,
  environment: string | undefined,
  config: InheritConfig,
  seen: string[] = [],
): Given[] | undefined {
  const given: Given[] = [];
  const list = (value: unknown): Node[] => {
    const entries =
      Array.isArray(value) || !environment
        ? value
        : resolveForEnvironment(value as Record<string, unknown>, environment, config).value;
    return Array.isArray(entries) ? entries.filter(isSchemaNode) : [];
  };
  const overrides = (entries: Node[], by: string, who: unknown[]): void =>
    entries.forEach((entry) => {
      const name = by ? `${by}.${entry.key}` : String(entry.key);
      const conditions = [...who, entry.conditions, entry.continue === true];
      given.push({
        by: `override ${show(name)}`,
        who: conditions,
        value: entry.mutate ?? entry.value,
        partly: entry.mutate !== undefined,
      });
      overrides(list(entry.overrides), name, conditions);
    });
  const key = String(source.variable);
  const own = (variable: Node, from: string) => {
    given.push({ by: from, who: "*", value: variable.defaultValue });
    if (variable.conditions !== undefined || variable.disabledValue !== undefined)
      given.push({
        by: "its disabled value",
        who: [variable.conditions, variable.useDefaultWhenDisabled === true],
        value: variable.disabledValue,
      });
  };

  if (typeof source.feature !== "string") {
    const variable = side.variable(key);
    if (!variable) return undefined;
    const { compose } = variable;
    own(variable, "");
    if (compose !== undefined) {
      // What it is composed from decides its value, and cannot be weighed through it.
      const id = `variable:${key}`;
      for (const part of typeof compose === "string"
        ? [{ variable: compose }]
        : Object.values(compose as Node).filter(isSchemaNode))
        given.push({
          by: "what it is composed from",
          who: part,
          value:
            typeof part.variable === "string" && !seen.includes(id)
              ? givenBy(part, side, environment, config, [...seen, id])
              : null,
          partly: true,
        });
    }
    overrides(list(variable.overrides), "", []);
    return given;
  }

  const feature = side.feature(source.feature);
  const declared = (feature?.variablesSchema as Node | undefined)?.[key];
  if (!feature || !isSchemaNode(declared)) return undefined;
  own(declared, "");
  // Who a rollout reaches is its percentage's to say, as it is for a flag a condition reads.
  for (const [kind, entries] of [
    ["variation", list(feature.variations)],
    ["rule", list(feature.rules)],
    ["force", list(feature.force)],
  ] as const)
    entries.forEach((entry, index) => {
      const by = `${kind} ${show(entry.value ?? entry.key ?? index + 1)}`;
      const values = entry.variables as Node | undefined;
      if (values && hasOwn(values, key))
        given.push({ by, who: entry.conditions, value: values[key] });
      const changed = (entry.variableOverrides as Node | undefined)?.[key];
      for (const override of list(changed))
        given.push({
          by,
          who: [entry.conditions, override.conditions],
          value: override.mutate ?? override.value,
          partly: override.mutate !== undefined,
        });
    });
  return given;
}

function at(value: unknown, path: ReadonlyArray<string | number>): unknown {
  return path.reduce<unknown>(
    (current, part) =>
      typeof current === "object" && current !== null && hasOwn(current as Node, String(part))
        ? (current as Record<string | number, unknown>)[part]
        : undefined,
    value,
  );
}

/** How a limit let more values through when its value changed, in words, or undefined when it did not. */
function loosened(
  limit: Limit,
  was: unknown,
  now: unknown,
  ifMissing: unknown,
): string | undefined {
  const fallback = isSchemaNode(ifMissing) ? ifMissing.value : undefined;
  const before = was ?? fallback;
  const after = now ?? fallback;
  const skips = ifMissing === "skip";
  if (show(before) === show(after)) return undefined;
  // Without a value the place lets everything through, or nothing.
  if (before === undefined || before === null)
    return skips ? undefined : `which gains ${show(after)}`;
  if (after === undefined || after === null)
    return skips ? `which loses ${show(before)}` : undefined;
  if (limit === "choices") {
    const known = new Set(Array.isArray(before) ? before.map(show) : []);
    const added = (Array.isArray(after) ? after : []).filter((value) => !known.has(show(value)));
    return added.length > 0 ? `which gains ${added.map(show).join(", ")}` : undefined;
  }
  if (typeof before !== "number" || typeof after !== "number") return "which changed";
  const raised = after > before;
  return raised === (limit === "upper")
    ? `${raised ? "raised" : "lowered"} from ${before} to ${after}`
    : undefined;
}

/** How many changes to one variable a reason names before it counts the rest. */
const NAMED = 3;

/** How a change to the variable one place reads let more values through there. */
function describeUse(use: Use, before: Given[], after: Given[]): string[] {
  const path = compileConditionPath(use.source.path as never) ?? [];
  const name = `variable ${show(use.source.variable)}${
    use.source.feature === undefined ? "" : ` of feature ${show(use.source.feature)}`
  }`;
  const say = (change: string) => `${use.at} reads ${name}, ${change}`;
  const part = ({ value, partly }: Given) => (partly ? value : at(value, path));
  const shape = (given: Given[]) => show(given.map(({ by, who, partly }) => [by, who, partly]));
  const same = shape(before) === shape(after);
  if (same && before.every((given, index) => show(part(given)) === show(part(after[index]))))
    return [];
  // Who gets which value changed, so no value before is the one after it in the same place.
  if (!same || !use.limit) return [say("which changed")];
  // One that is made from another changed. One made from a value that only got stricter is no
  // looser, so those that stayed the same need no weighing.
  if (before.some((given, index) => given.partly && show(given.value) !== show(after[index].value)))
    return [say("which changed")];

  const changes: string[] = [];
  before.forEach((given, index) => {
    if (given.partly) return;
    const was = part(given);
    const now = part(after[index]);
    const by = given.by ? ` by ${given.by}` : "";
    const weigh = (from: unknown, to: unknown, entry: string) => {
      const change = loosened(use.limit!, from, to, use.ifMissing);
      if (change) changes.push(say(`${change}${entry}${by}`));
    };
    if (!use.table) return weigh(was, now, "");
    const rows = [was, now].map((table) => (isSchemaNode(table) ? table : {}));
    for (const row of new Set(rows.flatMap((table) => Object.keys(table))))
      weigh(
        ...(rows.map((table) => (hasOwn(table, row) ? table[row] : undefined)) as [
          unknown,
          unknown,
        ]),
        ` for ${row}`,
      );
  });
  return changes.length > NAMED
    ? [...changes.slice(0, NAMED), `${changes.length - NAMED} more like it`]
    : changes;
}

/**
 * Whether a variable a delivered node itself reads, to decide whether a value
 * passes, gives someone another value than before.
 */
export function readsChanged(
  node: unknown,
  sides: { before: ReadSide; after: ReadSide },
  environment: string | undefined,
  config: InheritConfig,
): boolean {
  return usesOf(node).some((use) => {
    const was = givenBy(use.source, sides.before, environment, config);
    const now = givenBy(use.source, sides.after, environment, config);
    // Without a limit to weigh it by, any change counts.
    return was && now
      ? describeUse({ ...use, limit: undefined }, was, now).length > 0
      : Boolean(was) !== Boolean(now);
  });
}

/**
 * How a delivered schema lets more values through because a variable it reads
 * changed, where the schema reads it the same way on both sides. A limit that
 * is read is weighed as a written one is, by its default and by each override
 * while the same people get each, and any other change is listed, since nothing
 * here can weigh it.
 */
export function describeReadWidening(
  schemas: [before: unknown, after: unknown],
  sides: { before: ReadSide; after: ReadSide },
  environment: string | undefined,
  config: InheritConfig,
): string[] {
  return weighReadWidening(schemas, sides, environment, config).map(({ reason }) => reason);
}

/**
 * The reasons `describeReadWidening` gives, each saying whether it can change
 * the types generated from the schema, as the values of an `enum` read from a
 * variable do, and a limit read from one does not.
 */
export function weighReadWidening(
  [before, after]: [before: unknown, after: unknown],
  sides: { before: ReadSide; after: ReadSide },
  environment: string | undefined,
  config: InheritConfig,
): { reason: string; types: boolean }[] {
  // A branch that moved still reads what it read.
  const idOf = (use: Use) => show({ ...use, at: use.at.replace(/\boneOf\[\d+\]/g, "oneOf[]") });
  const unchanged = new Set(usesOf(before).map(idOf));
  const reasons = new Map<string, boolean>();
  for (const use of usesOf(after)) {
    if (!unchanged.has(idOf(use))) continue;
    const was = givenBy(use.source, sides.before, environment, config);
    const now = givenBy(use.source, sides.after, environment, config);
    if (was && now)
      describeUse(use, was, now).forEach((reason) =>
        reasons.set(reason, reasons.get(reason) || use.typed === true),
      );
  }
  return [...reasons].map(([reason, types]) => ({ reason, types }));
}
