import type { Schema, VariableMutationOperation, VariableMutations } from "@featurevisor/types";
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
  inlineReferences,
  isSchemaNode,
  resolveSchemaNode,
  schemaPathEnd,
  wholeChild,
  writtenSchemaNodes,
  type SchemaNode,
} from "../schemaNodes";
import { forEachSchemaRead } from "../schemaReads";
import { suggestKey } from "./diagnostics";
import { containsEmbed } from "./schemaEmbed";
import { changesReading } from "./schemaReading";
import {
  checkConditions,
  checkKey,
  createIsWritten,
  forEachEntry,
  type MutationFinding,
} from "./schemaEntries";
import { aroundChild, NOTHING_AROUND, type Around } from "./messageWarnings";
import { checkIssues, takesIssues } from "./schemaIssues";
import { createResolvedChecks, readable, step, withNode, type PathPart } from "./schemaResolved";

export type { MutationFinding };

type Node = SchemaNode;
type Path = (string | number)[];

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
 * Whether a schema or one it leads to varies, over the references not yet seen
 * or already answered. A `true` holds for the schema however the walk came to
 * it, so it is kept at once. A `false` met on the way can be a loop cut short.
 */
function reachesVarying(
  key: string,
  schemasByKey: Record<string, Schema>,
  known: Map<string, boolean>,
  seen: Set<string>,
): boolean {
  const answer = known.get(key);
  if (answer !== undefined) return answer;
  if (seen.has(key)) return false;
  seen.add(key);
  const schema = schemasByKey[key];
  if (!schema) return false;
  // A schema that embeds is the schema each environment names, even one schema everywhere.
  let varies = hasChangingRules(schema) || hasEmbed(schema);
  // What a keyword reads can be different for everyone.
  if (!varies) forEachSchemaRead(schema, () => (varies = true));
  varies ||= [...getSchemaReferences(schema)].some((each) =>
    reachesVarying(each, schemasByKey, known, seen),
  );
  if (varies) known.set(key, true);
  return varies;
}

const answered = new WeakMap<object, Map<string, boolean>>();

/**
 * Whether a schema varies, by environment or under conditions, itself or
 * through a schema it references, so no variable may use it: a variable's
 * schema, values and type are the same everywhere and for everyone.
 *
 * Every use of a schema asks, and the answer takes a walk of all it leads to,
 * so answers are kept for their set of schemas, which is complete by the time
 * anything is checked against it.
 */
export function schemaVaries(key: string, schemasByKey: Record<string, Schema>): boolean {
  let known = answered.get(schemasByKey);
  if (!known) answered.set(schemasByKey, (known = new Map()));
  const seen = new Set<string>();
  const varies = reachesVarying(key, schemasByKey, known, seen);
  // Nothing the walk reached varies, so neither does anything those lead to.
  if (!varies) for (const each of seen) known.set(each, false);
  return varies;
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
  const { projectConfig, schemasByKey, conditionsZodSchema } = options;
  const findings: MutationFinding[] = [];
  if (!isSchemaNode(root)) return findings;
  const { readOther } = options;
  const isWritten = createIsWritten(root, schemasByKey);
  const context = { schemasByKey, conditionsZodSchema, readOther, isWritten, findings };
  const { validate, asWritten } = createResolvedChecks(root, options, findings);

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
        checkConditions(mutation.conditions, whole, path, [...here, "conditions"], context);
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
  const visitNode = (node: unknown, whole: Node, path: Path, around: Around) => {
    if (!isSchemaNode(node)) return;
    visitLists(node, path, "mutations", (list, at) => checkMutations(node, whole, path, list, at));
    if (node.issues !== undefined && takesIssues(node, path, context))
      visitLists(node, path, "issues", (list, at) =>
        checkIssues(node, whole, path, list, at, context, around),
      );
    forEachSchemaChild(node, (child, part) =>
      visitNode(
        child,
        wholeChild(whole, child, part, schemasByKey),
        [...path, ...part],
        aroundChild(node, part[0], around, schemasByKey),
      ),
    );
  };
  visitNode(root, root as Node, [], NOTHING_AROUND);

  return findings;
}
