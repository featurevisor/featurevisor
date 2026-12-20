import type { Schema, VariableMutationOperation, VariableMutations } from "@featurevisor/types";
import { getComparisonReads } from "@featurevisor/expressions";
import { getReadComparisonIssues } from "./readTypes";
import type { ReadOther } from "./requiredVariablesSchema";
import { applyVariableOperations } from "@featurevisor/sdk";
import { isDefaultRead, isRead, READ_KEYWORDS } from "@featurevisor/schemas/internal";
import type { z } from "zod";

import type { AllowedConditions } from "../config";
import { mutationEntries, mutationEntryPath } from "../builder/mutationEntries";
import { compileVariableMutation } from "../builder/variableOverrideProgram";
import { getSchemaReferences } from "../targeting";
import {
  forEachSchemaChild,
  hasEmbed,
  hasOwn,
  inlineReferences,
  isSchemaNode,
  resolveSchemaNode,
  schemaPathEnd,
  wholeChild,
  withEveryField,
  writtenSchemaNodes,
  type SchemaNode,
} from "../schemaNodes";
import { forEachSchemaRead } from "../schemaReads";
import { getInputLeafIssues } from "./conditionSchema";
import { suggestKey } from "./diagnostics";
import { getMessagePlaceholders } from "./messagePlaceholders";
import { getMessageWarnings, hasTitle, UNTITLED_MESSAGE } from "./messageWarnings";
import { valueMatchesSchema } from "./featureSchema";
import { findReservedSchemaNames } from "./reservedNames";
import {
  getSchemaAnnotationFindings,
  showChoice,
  type WrittenReference,
} from "./schemaAnnotations";
import { containsEmbed } from "./schemaEmbed";
import { changesReading } from "./schemaReading";
import { getSchemaRuleFindings, NO_CHOICE } from "./schemaRules";
import { getSchemaReadFindings } from "./schemaReads";

type Node = SchemaNode;
type Path = (string | number)[];

export interface MutationFinding {
  path: Path;
  message: string;
  /** A stable code for machine readable output, such as `regex_backtracking`. */
  code?: string;
  /** Lint reports it as a warning, which does not fail it. */
  warning?: boolean;
}

/** A node's lists of mutations or issues: its list, or at a schema's root its list per environment. */
function entryLists(entries: unknown): unknown[][] {
  if (Array.isArray(entries)) return [entries];
  return isSchemaNode(entries) ? Object.values(entries).filter(Array.isArray) : [];
}

/** Whether a schema has rules that change, by environment or under conditions, at any node. */
function hasChangingRules(node: unknown): boolean {
  if (!isSchemaNode(node)) return false;
  if (entryLists(node.mutations).some((list) => list.length > 0)) return true;
  if (entryLists(node.issues).some((list) => list.length > 0)) return true;
  let inside = false;
  forEachSchemaChild(node, (child) => {
    inside = inside || hasChangingRules(child);
  });
  return inside;
}

/**
 * Whether a schema varies, by environment or under conditions, itself or
 * through a schema it references, so no variable may use it: a variable's
 * schema, values and type are the same everywhere and for everyone.
 */
export function schemaVaries(
  key: string,
  schemasByKey: Record<string, Schema>,
  seen = new Set<string>(),
): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  const schema = schemasByKey[key];
  if (!schema) return false;
  // A schema that embeds is the schema each environment names, even one schema everywhere.
  if (hasChangingRules(schema) || hasEmbed(schema)) return true;
  // What a keyword reads can be different for everyone.
  let reads = false;
  forEachSchemaRead(schema, () => (reads = true));
  if (reads) return true;
  for (const reference of getSchemaReferences(schema)) {
    if (schemaVaries(reference, schemasByKey, seen)) return true;
  }
  return false;
}

/** Whether an operation changes a node's `mutations` or `issues`, through its path or in a node it writes. */
function changesRules(operation: VariableMutationOperation): boolean {
  const end = schemaPathEnd(operation.path);
  if (end === "rules") return true;
  return (
    "value" in operation &&
    writtenSchemaNodes(end, operation.value).some(({ node }) => hasChangingRules(node))
  );
}

/** Whether an operation writes `embed` on a node, through its path or in a node it writes. */
function writesEmbed(operation: VariableMutationOperation): boolean {
  const { path } = operation;
  if (
    path.some((part, index) => part === "embed" && schemaPathEnd(path.slice(0, index)) === "node")
  )
    return true;
  return (
    "value" in operation &&
    writtenSchemaNodes(schemaPathEnd(path), operation.value).some(({ node }) => containsEmbed(node))
  );
}

type PathPart = VariableMutationOperation["path"][number];

/** What one part of an operation's path reaches in a value, or undefined when it reaches nothing. */
function step(current: unknown, part: PathPart): unknown {
  if (typeof part === "object") {
    return Array.isArray(current)
      ? current.find(
          (item) =>
            isSchemaNode(item) &&
            part.select.values.some((value) => item[part.select.property] === value),
        )
      : undefined;
  }
  if (Array.isArray(current) && typeof part === "number") return current[part];
  if (isSchemaNode(current) && typeof part === "string")
    return hasOwn(current, part) ? current[part] : undefined;
  return undefined;
}

/** The part of an operation's path that a value lacks, or undefined when it reaches. */
function missingPart(target: unknown, operation: VariableMutationOperation): number | undefined {
  let current = target;
  const last = operation.path.length - 1;
  for (let index = 0; index <= last; index++) {
    const part = operation.path[index];
    const next = step(current, part);
    if (next === undefined) {
      // A new key can be set at the end, as a new property is added, or a new item at a list's
      // end. Anything else must exist, as the schemas package requires, since the SDK ignores it.
      // A key of a list is left to applying it, which says the list is not a map.
      const mayBeNew = index === last && operation.op === "set";
      const addable = Array.isArray(current)
        ? part === current.length || typeof part === "string"
        : isSchemaNode(current) && typeof part === "string";
      return mayBeNew && addable ? undefined : index;
    }
    current = next;
  }
  return undefined;
}

/** What to write instead of a path whose part at an index is not there, where lint can tell. */
function missingHint(target: unknown, { op, path }: VariableMutationOperation, index: number) {
  const part = path[index];
  const owner = path.slice(0, index).reduce<unknown>(step, target);
  if (Array.isArray(owner) && typeof part === "string" && /^\d+$/.test(part))
    return ` An item of a list is named by its index in brackets, such as \`${readable([...path.slice(0, index), Number(part)], index)}\`.`;
  if (Array.isArray(owner) && typeof part === "number" && op === "set")
    return ` The list has ${owner.length} ${owner.length === 1 ? "item" : "items"}, so a new one goes at \`${readable([...path.slice(0, index), owner.length], index)}\`.`;
  if (index === path.length - 1 && /append|prepend/i.test(op) && typeof part === "string")
    return ` Write \`${part}: []\` there first, for the mutation to add to.`;
  return isSchemaNode(owner) && typeof part === "string"
    ? suggestKey(part, Object.keys(owner), { transpositions: true })
    : "";
}

/** The part of an operation's path that reads its value, when the path goes on inside the read, or undefined. */
function readReached(target: unknown, path: ReadonlyArray<PathPart>): number | undefined {
  let node = target;
  for (let index = 0; index < path.length - 1; index++) {
    if (schemaPathEnd(path.slice(0, index)) === "node") {
      if (READ_KEYWORDS.includes(String(path[index])) && isRead(step(node, path[index])))
        return index;
      if (path[index] === "annotations" && path[index + 1] === "default")
        return index + 2 < path.length && isSchemaNode(node) && isDefaultRead(node)
          ? index + 1
          : undefined;
    }
    node = step(node, path[index]);
  }
  return undefined;
}

interface TypeChange {
  at: PathPart[];
  from: unknown;
  to: unknown;
}

/**
 * Where a node a mutation writes, or a node inside it, has another `type`
 * than the node it replaces, following `schema` references on both sides. A
 * node written where none was is new, so it changes no type.
 */
function findTypeChange(
  target: unknown,
  operation: VariableMutationOperation,
  schemasByKey: Record<string, Schema>,
): TypeChange | undefined {
  if (operation.op !== "set") return undefined;
  const compare = (written: unknown, replaced: unknown, at: PathPart[]): TypeChange | undefined => {
    // A reference that names no schema is reported on its own.
    const before = resolveSchemaNode(replaced, schemasByKey);
    const after = resolveSchemaNode(written, schemasByKey);
    if (!before || !after) return undefined;
    if (after.type !== before.type) return { at, from: before.type, to: after.type };
    let found: TypeChange | undefined;
    // A node that resolves is a node, so its children are the ones it writes.
    forEachSchemaChild(written as Node, (child, parts) => {
      found ||= compare(child, parts.reduce<unknown>(step, before), [...at, ...parts]);
    });
    return found;
  };
  // A node's `schema` pointed at another schema writes that schema in the node's place.
  const owner = operation.path.slice(0, -1);
  if (
    operation.path[operation.path.length - 1] === "schema" &&
    schemaPathEnd(owner) === "node" &&
    typeof operation.value === "string"
  ) {
    return compare({ schema: operation.value }, owner.reduce<unknown>(step, target), owner);
  }
  for (const { node, path } of writtenSchemaNodes(schemaPathEnd(operation.path), operation.value)) {
    const at = [...operation.path, ...path];
    const found = compare(node, at.reduce<unknown>(step, target), at);
    if (found) return found;
  }
  return undefined;
}

function describeType(type: unknown): string {
  return type === undefined ? "no `type`" : `type ${JSON.stringify(type)}`;
}

function readable(path: VariableMutationOperation["path"], upTo: number): string {
  return path
    .slice(0, upTo + 1)
    .map((part) =>
      typeof part === "object"
        ? `[${part.select.property}=${part.select.values[0]}]`
        : typeof part === "number"
          ? `[${part}]`
          : part,
    )
    .join(".")
    .replace(/\.\[/g, "[");
}

/** Whether conditions read the value validated, on either side of a comparison, through any group. */
function readsInput(conditions: unknown): boolean {
  if (Array.isArray(conditions)) return conditions.some(readsInput);
  if (!isSchemaNode(conditions)) return false;
  if (getComparisonReads(conditions).some((read) => read.kind === "input")) return true;
  return ["and", "or", "not"].some((group) => readsInput(conditions[group]));
}

/** A copy of the root with the node at a path replaced, so the whole file can be validated. */
function withNode(root: unknown, path: Path, node: unknown): unknown {
  if (path.length === 0) return node;
  const [head, ...rest] = path;
  if (Array.isArray(root)) {
    const copy = root.slice();
    copy[head as number] = withNode(root[head as number], rest, node);
    return copy;
  }
  const record = root as Node;
  return { ...record, [head]: withNode(record[head as string], rest, node) };
}

/** Each `default` annotation in a schema that its own node's rules reject, by where it sits. */
function failingDefaults(
  node: unknown,
  at: Path,
  schemasByKey: Record<string, Schema>,
  out: Path[] = [],
): Path[] {
  if (!isSchemaNode(node)) return out;
  const annotations = node.annotations;
  if (
    isSchemaNode(annotations) &&
    hasOwn(annotations, "default") &&
    !isDefaultRead(node) &&
    !valueMatchesSchema(node, annotations.default, schemasByKey)
  ) {
    out.push([...at, "annotations", "default"]);
  }
  forEachSchemaChild(node, (child, part) =>
    failingDefaults(child, [...at, ...part], schemasByKey, out),
  );
  return out;
}

/** The field a dot path names in a node, through references, or undefined when there is none. */
function fieldAt(
  node: Node,
  fieldPath: string,
  schemasByKey: Record<string, Schema>,
): Node | undefined {
  let current: Node | undefined = withEveryField(node, schemasByKey);
  let field: Node | undefined;
  for (const part of fieldPath.split(".")) {
    const properties = current && isSchemaNode(current.properties) ? current.properties : undefined;
    if (!properties || !hasOwn(properties, part) || !isSchemaNode(properties[part]))
      return undefined;
    field = properties[part] as Node;
    current = withEveryField(field, schemasByKey);
  }
  return field;
}

function namesField(node: Node, fieldPath: string, schemasByKey: Record<string, Schema>): boolean {
  return !!fieldAt(node, fieldPath, schemasByKey);
}

function fieldNames(node: Node, schemasByKey: Record<string, Schema>): string {
  const own = withEveryField(node, schemasByKey);
  return (
    (own && isSchemaNode(own.properties) ? Object.keys(own.properties) : []).join(", ") || "none"
  );
}

/** Calls `visit` with each entry of a list of issues or mutations that is a map, and its path. */
function forEachEntry(list: unknown, at: Path, visit: (entry: Node, here: Path) => void) {
  if (!Array.isArray(list)) return;
  list.forEach((entry, index) => {
    if (isSchemaNode(entry)) visit(entry, [...at, index]);
  });
}

/** Reports a key an issue or a mutation shares with an earlier one in its node, then records it. */
function checkKey(
  keys: Set<string>,
  entry: Node,
  here: Path,
  noun: "Issue" | "Mutation",
  findings: MutationFinding[],
) {
  if (keys.has(entry.key as string)) {
    findings.push({
      path: [...here, "key"],
      message: `${noun} key "${entry.key}" is used twice in this node.`,
    });
  }
  keys.add(entry.key as string);
}

/** What a schema says before a mutation, and where the mutation writes references out. */
interface Written {
  /** The findings of the schema as written, by key, which no mutation causes. */
  own: ReadonlySet<string>;
  /** Where each written out reference sits in the file, and the schema it came from. */
  written: WrittenReference[];
}

const NO_WRITTEN: Written = { own: new Set<string>(), written: [] };

/** Marks a failing default's key in what a schema already says, beside findings keyed by path and message. */
const DEFAULT = "default:";

/** What a finding of a schema says and where, to report each once. */
function findingKey({ path, message }: { path: Path; message: string }): string {
  return JSON.stringify([path, message]);
}

/** One operation of a `mutate`, with the notation it was written in and where that `mutate` sits. */
interface Step {
  operation: VariableMutationOperation;
  notation: string;
  mutate: Path;
}

/** Why the SDK cannot apply an operation that compiles and reaches into its node, in lint's words. */
const NOT_APPLIED: Record<string, string> = {
  "Variable mutation expected an array": "what it reaches is not a list",
  "Variable mutation expected an object": "what it reaches is not a map",
};

/**
 * A node with steps applied in order, or the first step that cannot apply and
 * why. A step that goes on past a reference changes that use of the schema, as
 * if the schema were written there.
 */
function applySteps(
  node: unknown,
  steps: Step[],
  schemasByKey: Record<string, Schema>,
): { value: unknown } | { failed: Step; reason: string } {
  let value = node;
  for (const step of steps) {
    try {
      value = inlineReferences(value, step.operation.path, schemasByKey);
      // What the steps before it took away is not there for it, which the schemas package refuses.
      const missing = missingPart(value, step.operation);
      if (missing !== undefined)
        return {
          failed: step,
          reason: `\`${readable(step.operation.path, missing)}\` is not there`,
        };
      value = applyVariableOperations(value as never, [step.operation]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        failed: step,
        reason: NOT_APPLIED[message] ?? `applying it fails with "${message}"`,
      };
    }
  }
  return { value };
}

interface MutationLintOptions {
  projectConfig: { environments?: unknown; allowedConditions?: AllowedConditions };
  schemasByKey: Record<string, Schema>;
  /** The schema files' own Zod, which every resolved and mutated schema must pass. */
  schemaZodSchema: z.ZodTypeAny;
  /** Conditions as features take them, with `input` leaves too. */
  conditionsZodSchema: z.ZodTypeAny;
  /** What a comparison's `valueFrom` reads, when it is not another field. */
  readOther?: ReadOther;
}

/**
 * Checks a schema file's `environments` and `mutations`: every path in a
 * `mutate` reaches into what it changes, every environment's resolved schema
 * and every combination of a node's mutations is still a valid schema,
 * conditions are valid with `input` paths that name fields of their node, keys
 * are unique within a node, and no mutation changes a `type`.
 */
export function getSchemaMutationFindings(
  root: unknown,
  options: MutationLintOptions,
): MutationFinding[] {
  const { projectConfig, schemasByKey, schemaZodSchema, conditionsZodSchema } = options;
  const findings: MutationFinding[] = [];
  if (!isSchemaNode(root)) return findings;

  /** Compiles a `mutate`, reporting what does not compile or reach into its target. */
  const compile = (
    mutate: unknown,
    node: unknown,
    path: Path,
    forbidType: boolean,
  ): Step[] | undefined => {
    if (!isSchemaNode(mutate) && !Array.isArray(mutate)) {
      findings.push({
        path,
        message:
          "`mutate` must be a map from paths to the values they set, such as `properties.displayName.maxLength: 60`, or a list of such maps.",
      });
      return undefined;
    }
    let entries: [string, unknown][];
    try {
      entries = mutationEntries(mutate as VariableMutations);
    } catch (error) {
      findings.push({ path, message: (error as Error).message });
      return undefined;
    }
    const operations: Step[] = [];
    entries.forEach(([notation, value], index) => {
      const at = [...path, ...mutationEntryPath(mutate as VariableMutations, index, notation)];
      let operation: VariableMutationOperation;
      try {
        operation = compileVariableMutation(notation, value);
      } catch (error) {
        findings.push({ path: at, message: (error as Error).message });
        return;
      }
      const target = inlineReferences(node, operation.path, schemasByKey);
      // `embed` is resolved before a datafile is built, so nothing applied later can write it.
      if (writesEmbed(operation)) {
        findings.push({
          path: at,
          message:
            "`embed` goes only at the root of a schema file, and a mutation cannot write it. Name the schemas to embed in the root's `embed`.",
        });
        return;
      }
      // A datafile carries a node's mutations and issues compiled, and the values a mutation writes as written.
      if (changesRules(operation)) {
        findings.push({
          path: at,
          message:
            "A mutation cannot change `mutations` or `issues`, which apply when validating as the datafile compiles them. Write them on the node they belong to, where their conditions read its fields.",
        });
        return;
      }
      const read = readReached(target, operation.path);
      if (read !== undefined) {
        findings.push({
          path: at,
          message: `\`${readable(operation.path, read)}\` reads its value, and a mutation writes a read whole. Set \`${readable(operation.path, read)}\` to the source it reads instead.`,
        });
        return;
      }
      const missing = missingPart(target, operation);
      if (missing !== undefined) {
        findings.push({
          path: at,
          message: `\`${notation}\` reaches nothing: \`${readable(operation.path, missing)}\` is not there.${missingHint(target, operation, missing)} A mutation changes what exists, and creates no objects on the way.`,
        });
        return;
      }
      // A vocabulary is the project's, checked by lint and never delivered, so nothing changes it.
      const vocabulary = operation.path.find(
        (step, index) =>
          (step === "optionSchema" || step === "annotationsSchema") &&
          !["properties", "messages", "annotations", "options"].includes(
            String(operation.path[index - 1]),
          ),
      );
      if (vocabulary !== undefined) {
        findings.push({
          path: at,
          message: `A mutation cannot change \`${vocabulary}\`, a vocabulary lint checks annotations against, which never reaches a datafile.`,
        });
        return;
      }
      // How a field is read stays the same, so a form can tell what it will send.
      if (changesReading(operation, target)) {
        findings.push({
          path: at,
          message:
            "A mutation cannot change `blank` or `trim`, so a field is read the same whatever matches. Set them on the field, and write the same ones when a mutation writes the field whole.",
        });
        return;
      }
      // A node's own `type`, never a message or an annotation of that name, nor a field named so.
      const typeAtNode =
        operation.path[operation.path.length - 1] === "type" &&
        schemaPathEnd(operation.path.slice(0, -1)) === "node";
      const typeChange =
        forbidType && !typeAtNode && findTypeChange(target, operation, schemasByKey);
      if (forbidType && (typeAtNode || typeChange)) {
        findings.push({
          path: at,
          message:
            "A mutation cannot change a `type`, so a field's type is the same whatever matches, for reading form data and for generated types." +
            (typeChange
              ? ` It writes ${describeType(typeChange.to)} at \`${readable(typeChange.at, typeChange.at.length)}\`, which has ${describeType(typeChange.from)}.`
              : ""),
        });
        return;
      }
      operations.push({ operation, notation, mutate: path });
    });
    return operations.length === entries.length ? operations : undefined;
  };

  // A default the authored rules reject is the annotations check's to report, and each
  // other one is reported once, by the first resolved or mutated schema it fails in.
  const reportedDefaults = new Set(
    failingDefaults(root, [], schemasByKey).map((at) => JSON.stringify(at)),
  );
  // So is every reserved name a mutation writes, and every other annotation finding, by where
  // it sits and what it says.
  const reportedNames = new Set(findReservedSchemaNames(root).map(findingKey));
  const authoredAnnotations = getSchemaAnnotationFindings(root, schemasByKey);
  const reportedAnnotations = new Set(
    [...authoredAnnotations.errors, ...authoredAnnotations.warnings].map(findingKey),
  );
  // What the schema reads as written, reported where it is, and then once for what mutations write.
  const reportedReads = new Set<string>();
  const reportedMessages = new Set(getMessageWarnings(root, schemasByKey).map(findingKey));
  const reportedRules = new Set(getSchemaRuleFindings(root, schemasByKey).map(findingKey));
  for (const finding of getSchemaReadFindings(root, schemasByKey, options.readOther)) {
    reportedReads.add(findingKey(finding));
    findings.push(finding);
  }

  /**
   * Whether an `options` entry names a choice the schema as written lists, which a
   * mutation leaves out of its `enum`. The choice keeps what is said about it, for
   * wherever the mutation does not match.
   */
  const narrowedAway = ({ path, unlistedChoice }: { path: Path; unlistedChoice?: string }) => {
    if (unlistedChoice === undefined) return false;
    // From `<node>.annotations.options.<choice>` to `<node>.enum`.
    const list = [...path.slice(0, -3), "enum"];
    const choices = list.reduce<unknown>(step, inlineReferences(root, list, schemasByKey));
    return (
      Array.isArray(choices) && choices.some((choice) => showChoice(choice) === unlistedChoice)
    );
  };

  /**
   * What a schema already says before any mutation, with the references a set of steps
   * goes through written out: the findings of a referenced schema's own content, which
   * its own file checks with its own vocabulary and no mutation causes. Worked out once
   * per node and set of references.
   */
  const asWritten = (() => {
    const cache: Record<string, Written> = {};
    return (node: unknown, path: Path, steps: Step[]): Written => {
      const key = JSON.stringify([path, steps.map((each) => each.operation.path)]);
      if (cache[key]) return cache[key];
      const places: { at: ReadonlyArray<unknown>; schema: string }[] = [];
      const inlined = steps.reduce(
        (value, each) =>
          inlineReferences(value, each.operation.path, schemasByKey, undefined, places),
        node,
      );
      // No reference is written out, so what the schema says is what its own file's checks read.
      if (inlined === node) return (cache[key] = NO_WRITTEN);
      // Where each sits in the file, so what is inside one is judged by the schema it came from.
      const written = places.map(({ at, schema }) => ({ path: [...path, ...at], schema }));
      const schema = withNode(root, path, inlined);
      const own = new Set<string>();
      if (schemaZodSchema.safeParse(schema).success) {
        for (const finding of findReservedSchemaNames(schema)) own.add(findingKey(finding));
        for (const finding of getSchemaRuleFindings(schema, schemasByKey))
          own.add(findingKey(finding));
        for (const at of failingDefaults(schema, [], schemasByKey))
          own.add(DEFAULT + JSON.stringify(at));
        for (const finding of getSchemaReadFindings(schema, schemasByKey, options.readOther))
          own.add(findingKey(finding));
        for (const finding of getMessageWarnings(schema, schemasByKey))
          own.add(findingKey(finding));
        const annotations = getSchemaAnnotationFindings(schema, schemasByKey, written);
        for (const finding of [...annotations.errors, ...annotations.warnings])
          own.add(findingKey(finding));
      }
      return (cache[key] = { own, written });
    };
  })();

  /** Reports a resolved or mutated schema's issues under the entry that made it, and whether it passed. */
  const validate = (
    schema: unknown,
    path: Path,
    what: string,
    together = false,
    { own: already, written }: Written = NO_WRITTEN,
  ): boolean => {
    for (const reserved of findReservedSchemaNames(schema)) {
      if (reportedNames.has(findingKey(reserved)) || already.has(findingKey(reserved))) continue;
      reportedNames.add(findingKey(reserved));
      findings.push({
        path,
        message: `${what}, the schema fails: ${reserved.message} (at ${readable(reserved.path, reserved.path.length)})`,
        code: "reserved_name",
      });
    }
    const result = schemaZodSchema.safeParse(schema);
    if (result.success) {
      // A mutation can write a rule that does nothing, or leave one nothing passes.
      for (const finding of getSchemaRuleFindings(schema, schemasByKey)) {
        if (reportedRules.has(findingKey(finding)) || already.has(findingKey(finding))) continue;
        reportedRules.add(findingKey(finding));
        // Mutations that each take choices away need not match together, so that list alone can be empty.
        if (together && finding.message === NO_CHOICE) continue;
        const where = readable(finding.path, finding.path.length) || "the root";
        findings.push({
          ...finding,
          path,
          message: `${what}${finding.warning ? ":" : ", the schema fails:"} ${finding.message} (at ${where})`,
        });
      }
      // A mutation can set a default, or change the rules a default must pass.
      for (const at of failingDefaults(schema, [], schemasByKey)) {
        // By the parts of the path, since a field's name can hold a dot.
        if (reportedDefaults.has(JSON.stringify(at)) || already.has(DEFAULT + JSON.stringify(at)))
          continue;
        reportedDefaults.add(JSON.stringify(at));
        findings.push({
          path,
          message: `${what}, the \`default\` at ${readable(at, at.length)} does not pass its field's rules.`,
        });
      }
      // A mutation can read a limit, or change what a read is checked against.
      for (const finding of getSchemaReadFindings(schema, schemasByKey, options.readOther)) {
        if (reportedReads.has(findingKey(finding)) || already.has(findingKey(finding))) continue;
        reportedReads.add(findingKey(finding));
        findings.push({
          path,
          message: `${what}: ${finding.message} (at ${readable(finding.path, finding.path.length)})`,
          ...(finding.code ? { code: finding.code } : {}),
        });
      }
      // A mutation can word an issue that an enclosing object's messages already word.
      for (const finding of getMessageWarnings(schema, schemasByKey)) {
        if (reportedMessages.has(findingKey(finding)) || already.has(findingKey(finding))) continue;
        reportedMessages.add(findingKey(finding));
        findings.push({
          path,
          message: `${what}: ${finding.message} (at ${readable(finding.path, finding.path.length)})`,
          code: finding.code,
          warning: true,
        });
      }
      // A mutation can write annotations, or change what they are checked against.
      const { errors, warnings } = getSchemaAnnotationFindings(schema, schemasByKey, written);
      for (const [finding, warning] of [
        ...errors
          .filter((finding) => !finding.failingDefault && !narrowedAway(finding))
          .map((f) => [f, false] as const),
        ...warnings.map((f) => [f, true] as const),
      ]) {
        if (reportedAnnotations.has(findingKey(finding)) || already.has(findingKey(finding)))
          continue;
        reportedAnnotations.add(findingKey(finding));
        const where = readable(finding.path, finding.path.length) || "the root";
        findings.push(
          warning
            ? {
                path,
                message: `${what}: ${finding.message} (at ${where})`,
                code: "option_without_title",
                warning,
              }
            : { path, message: `${what}, the annotations fail: ${finding.message} (at ${where})` },
        );
      }
      return true;
    }
    // Two checks can find one thing, such as a lower bound above the upper one.
    const messages = result.error.issues.map(
      (issue) =>
        `${what}, the schema fails: ${issue.message} (at ${issue.path.join(".") || "the root"})`,
    );
    for (const message of new Set(messages)) findings.push({ path, message });
    return false;
  };

  /** Checks the `input` leaves of a mutation's or an issue's conditions against the fields of its node. */
  const checkInputs = (conditions: unknown, node: Node, path: Path) => {
    const visit = (value: unknown, at: Path) => {
      if (Array.isArray(value)) return value.forEach((child, i) => visit(child, [...at, i]));
      if (!isSchemaNode(value)) return;
      for (const group of ["and", "or", "not"])
        if (Array.isArray(value[group])) visit(value[group], [...at, group]);
      for (const [field, read] of [
        [["input"], value.input],
        [["valueFrom", "input"], isSchemaNode(value.valueFrom) ? value.valueFrom.input : undefined],
      ] as const) {
        if (typeof read === "string" && !namesField(node, read, schemasByKey)) {
          findings.push({
            path: [...at, ...field],
            message: `\`input('${read}')\` names no field of this node, whose fields are ${fieldNames(node, schemasByKey)}. Paths are relative to the node a mutation or an issue sits on.`,
          });
        }
      }
      if (typeof value.operator !== "string") return;
      const from = isSchemaNode(value.valueFrom) ? value.valueFrom.input : undefined;
      // An attribute or a variable compared with a field: both reads suit each other.
      if (typeof value.input !== "string") {
        const field = typeof from === "string" ? fieldAt(node, from, schemasByKey) : undefined;
        // The left side, in the shape `valueFrom` names a read.
        const shape = Object.fromEntries(
          ["attribute", "feature", "variable", "path"]
            .filter((key) => value[key] !== undefined)
            .map((key) => [key, value[key]]),
        );
        const left = field ? options.readOther?.(shape) : undefined;
        if (!left || !("read" in left)) return;
        for (const issue of getReadComparisonIssues(
          value.operator,
          left.read,
          { label: `field "${from}"`, schema: field as Schema },
          schemasByKey,
        ))
          findings.push({ path: [...at, ...issue.path], message: issue.message });
        return;
      }
      // The operator and value must suit the field compared, as an attribute's must.
      const own = fieldAt(node, value.input, schemasByKey);
      const other = typeof from === "string" ? fieldAt(node, from, schemasByKey) : undefined;
      if (!own || (typeof from === "string" && !other)) return;
      // A field compared with an attribute or a variable: the operator suits the field, and
      // both reads suit each other.
      if (value.valueFrom !== undefined && typeof from !== "string") {
        const read = options.readOther?.(value.valueFrom);
        if (!read || !("read" in read)) return;
        // A version with a numeric operator is left to the reads, which may both be versions.
        const version =
          ["greaterThan", "greaterThanOrEquals", "lessThan", "lessThanOrEquals"].includes(
            value.operator,
          ) && (own as { format?: unknown }).format === "semver";
        const issues = version
          ? []
          : getInputLeafIssues(value as never, own as never, undefined, schemasByKey);
        if (!issues.length)
          issues.push(
            ...getReadComparisonIssues(
              value.operator,
              { label: `field "${value.input}"`, schema: own as Schema },
              read.read,
              schemasByKey,
            ),
          );
        for (const issue of issues)
          findings.push({ path: [...at, ...issue.path], message: issue.message });
        return;
      }
      for (const issue of getInputLeafIssues(
        value as never,
        own as never,
        other as never,
        schemasByKey,
      ))
        findings.push({ path: [...at, ...issue.path], message: issue.message });
    };
    visit(conditions, path);
  };

  /** Checks conditions as conditions, and their `input` leaves against the node's fields. */
  const checkConditions = (conditions: unknown, node: Node, at: Path): boolean => {
    const parsed = conditionsZodSchema.safeParse(conditions);
    let valid = true;
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const { code, warning } =
          (issue as { params?: { code?: string; warning?: boolean } }).params || {};
        if (!warning) valid = false;
        findings.push({
          path: [...at, ...(issue.path as Path)],
          message: issue.message,
          ...(code ? { code } : {}),
          ...(warning ? { warning } : {}),
        });
      }
    }
    if (valid) checkInputs(conditions, node, at);
    return valid;
  };

  /** Issues an object reports when their conditions match, after its own rules, nested at any depth. */
  /** Whether a node can take issues, which compare an object's fields, reporting it once when not. */
  const takesIssues = (node: Node, path: Path) => {
    const own = withEveryField(node, schemasByKey);
    if (own && (own.type === "object" || isSchemaNode(own.properties))) return true;
    findings.push({
      path: [...path, "issues"],
      message: "`issues` goes on object nodes only, since its entries compare an object's fields.",
    });
    return false;
  };

  /** One list of an object's issues, at a path, nested at any depth, which read the fields of `whole`. */
  const checkIssues = (node: Node, whole: Node, list: unknown[], at: Path) => {
    // Keys are unique across the whole tree, since each is an issue's `params.refine`.
    const keys = new Set<string>();
    const visitEntries = (list: unknown, at: Path, readsAbove: boolean) => {
      forEachEntry(list, at, (entry, here) => {
        checkKey(keys, entry, here, "Issue", findings);
        const valid = checkConditions(entry.conditions, whole, [...here, "conditions"]);
        // An entry nested under others matches only when they do, so their inputs count too.
        const reads = readsAbove || (valid && readsInput(entry.conditions));
        const nested = Array.isArray(entry.issues) ? entry.issues : undefined;
        if (entry.message === undefined) {
          if (!nested) {
            findings.push({
              path: [...here, "message"],
              message:
                "An issue needs a `message`, or `issues` nested under it, which it groups under its conditions.",
            });
          } else if (entry.path !== undefined) {
            findings.push({
              path: [...here, "path"],
              message:
                "An issue's `path` says where its `message` goes, so an entry that only groups others takes none.",
            });
          }
        } else if (valid && !reads) {
          findings.push({
            path: [...here, "conditions"],
            message:
              "An issue's conditions read at least one `input`, or it would fail every value for everyone they match. They say when a value fails, such as `input('confirmPassword') != input('password')`.",
          });
        }
        // One field, or each of a list, relative to the node.
        const paths = typeof entry.path === "string" ? [entry.path] : entry.path;
        if (Array.isArray(paths)) {
          paths.forEach((fieldPath, index) => {
            if (typeof fieldPath !== "string" || namesField(whole, fieldPath, schemasByKey)) return;
            findings.push({
              path: Array.isArray(entry.path) ? [...here, "path", index] : [...here, "path"],
              message: `\`${fieldPath}\` names no field of this node, whose fields are ${fieldNames(whole, schemasByKey)}. An issue's path is relative to the node it sits on.`,
            });
          });
        }
        const params = isSchemaNode(entry.params) ? entry.params : undefined;
        if (params && entry.message === undefined) {
          findings.push({
            path: [...here, "params"],
            message:
              "An issue's `params` fill its `message`, so an entry that only groups others takes none. Set them on the entries it groups.",
          });
        }
        for (const [name, param] of Object.entries(params || {})) {
          if (!isSchemaNode(param) || typeof param.input !== "string") continue;
          if (namesField(whole, param.input, schemasByKey)) continue;
          findings.push({
            path: [...here, "params", name, "input"],
            message: `\`${param.input}\` names no field of this node, whose fields are ${fieldNames(whole, schemasByKey)}. A param reads a field relative to the node the issue sits on.`,
          });
        }
        if (typeof entry.message === "string") {
          // Every issue carries `refine` and `title`, and an entry's issue its own params too.
          const names = ["refine", "title", ...Object.keys(params || {})];
          const placeholders = getMessagePlaceholders(entry.message);
          for (const placeholder of placeholders) {
            if (names.includes(placeholder)) continue;
            findings.push({
              path: [...here, "message"],
              message: `Placeholder "{${placeholder}}" is neither a param of this issue nor one every issue carries. Use ${names.map((name) => `{${name}}`).join(", ")}, add it to \`params\`, or write {{ and }} for literal braces.`,
            });
          }
          // `{title}` is the title of the field the issue sits at, or of the node without a path.
          const targets = Array.isArray(paths)
            ? paths.map((fieldPath) =>
                typeof fieldPath === "string" ? fieldAt(whole, fieldPath, schemasByKey) : undefined,
              )
            : [node];
          if (
            placeholders.includes("title") &&
            targets.some((target) => target && !hasTitle(target, schemasByKey))
          )
            findings.push({
              path: [...here, "message"],
              message: UNTITLED_MESSAGE,
              code: "message_without_title",
              warning: true,
            });
        }
        visitEntries(nested, [...here, "issues"], reads);
      });
    };
    visitEntries(list, at, false);
  };

  /**
   * One list of a node's mutations, at a path, nested at any depth: each
   * mutation after the ones it is nested in, then all of them together. Their
   * conditions read the fields of `whole`.
   */
  const checkMutations = (node: Node, whole: Node, path: Path, list: unknown[], at: Path) => {
    // Keys are unique across the whole tree, since an issue names the mutation by its key.
    const keys = new Set<string>();
    const all: { key: string; steps: Step[] }[] = [];
    let complete = true;
    /**
     * `chain` holds the node as the mutations it is nested in leave it, or
     * undefined when one of them failed.
     */
    const visitList = (
      entries: unknown,
      at: Path,
      chain: { value: unknown; steps: Step[] } | undefined,
    ) => {
      forEachEntry(entries, at, (mutation, here) => {
        checkKey(keys, mutation, here, "Mutation", findings);
        checkConditions(mutation.conditions, whole, [...here, "conditions"]);
        const nested = Array.isArray(mutation.mutations) ? mutation.mutations : undefined;
        let next = chain;
        if (mutation.mutate === undefined) {
          if (!nested) {
            findings.push({
              path: [...here, "mutate"],
              message:
                "A mutation needs a `mutate`, or `mutations` nested under it, which it groups under its conditions.",
            });
          }
        } else if (!chain) {
          complete = false;
        } else {
          // A nested mutation changes what the ones around it leave, so it can reach what they add.
          const steps = compile(mutation.mutate, chain.value, [...here, "mutate"], true);
          const applied = steps && applySteps(chain.value, steps, schemasByKey);
          if (!steps || !applied || "failed" in applied) {
            if (applied && "failed" in applied) {
              findings.push({
                path: applied.failed.mutate,
                message: `With mutation "${mutation.key}", \`${applied.failed.notation}\` cannot apply, since ${applied.reason}.`,
              });
            }
            complete = false;
            next = undefined;
          } else {
            all.push({ key: String(mutation.key), steps });
            const through = [...chain.steps, ...steps];
            next = { value: applied.value, steps: through };
            validate(
              withNode(root, path, applied.value),
              here,
              `With mutation "${mutation.key}"`,
              false,
              asWritten(node, path, through),
            );
          }
        }
        visitList(nested, [...here, "mutations"], next);
      });
    };
    visitList(list, at, { value: node, steps: [] });
    // Every mutation can match together, so the rules must hold with all of them applied.
    if (complete && all.length > 1) {
      const applied = applySteps(
        node,
        all.flatMap(({ steps }) => steps),
        schemasByKey,
      );
      if ("failed" in applied) {
        const owner = all.find(({ steps }) => steps.includes(applied.failed))!;
        findings.push({
          path: applied.failed.mutate,
          message: `With every mutation applied, \`${applied.failed.notation}\` of mutation "${owner.key}" cannot apply, since ${applied.reason}.`,
        });
      } else {
        validate(
          withNode(root, path, applied.value),
          at,
          "With every mutation applied",
          true,
          asWritten(
            node,
            path,
            all.flatMap(({ steps }) => steps),
          ),
        );
      }
    }
  };

  const configured = Array.isArray(projectConfig.environments)
    ? (projectConfig.environments as string[])
    : undefined;

  /**
   * A node's mutations or issues: a list, the same in every environment, or at
   * a schema's root in a project with environments, a list per environment
   * instead. Calls `check` with each list to check and where it is.
   */
  const visitLists = (
    node: Node,
    path: Path,
    field: "mutations" | "issues",
    check: (list: unknown[], at: Path) => void,
  ) => {
    const value = node[field];
    if (Array.isArray(value)) {
      check(value, [...path, field]);
      return;
    }
    if (!isSchemaNode(value)) return;
    if (path.length > 0) {
      findings.push({
        path: [...path, field],
        message: `Only a schema's root lists its ${field} by environment. A field's ${field} are a list, the same in every environment.`,
      });
    } else if (!configured) {
      findings.push({
        path: [field],
        message: `Listing ${field} by environment needs a project with environments, so this schema's \`${field}\` are a list. In a project with sets, each set has its own schema files.`,
      });
    } else {
      for (const [environment, list] of Object.entries(value)) {
        const at: Path = [field, environment];
        if (!configured.includes(environment)) {
          findings.push({
            path: at,
            message: `Unknown environment "${environment}". Environments: ${configured.join(", ")}.`,
          });
        } else if (Array.isArray(list)) check(list, at);
      }
    }
  };

  // Mutations and issues under conditions, at any node, applied when validating.
  const visitNode = (node: unknown, whole: Node, path: Path) => {
    if (!isSchemaNode(node)) return;
    visitLists(node, path, "mutations", (list, at) => checkMutations(node, whole, path, list, at));
    if (node.issues !== undefined && takesIssues(node, path))
      visitLists(node, path, "issues", (list, at) => checkIssues(node, whole, list, at));
    forEachSchemaChild(node, (child, part) =>
      visitNode(child, wholeChild(whole, child, part, schemasByKey), [...path, ...part]),
    );
  };
  visitNode(root, root as Node, []);

  return findings;
}
