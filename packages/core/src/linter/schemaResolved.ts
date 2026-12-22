import type { Schema, VariableMutationOperation } from "@featurevisor/types";
import { isDefaultRead } from "@featurevisor/schemas/internal";
import type { z } from "zod";

import {
  forEachSchemaChild,
  hasOwn,
  inlineReferences,
  isSchemaNode,
  type SchemaNode,
} from "../schemaNodes";
import { valueMatchesSchema } from "./featureSchema";
import { getMessageWarnings } from "./messageWarnings";
import type { ReadOther } from "./requiredVariablesSchema";
import { findReservedSchemaNames } from "./reservedNames";
import {
  getSchemaAnnotationFindings,
  showChoice,
  type WrittenReference,
} from "./schemaAnnotations";
import type { MutationFinding } from "./schemaEntries";
import { getSchemaReadFindings } from "./schemaReads";
import { getSchemaRuleFindings, NO_CHOICE } from "./schemaRules";

// What a schema fails once references are written out or mutations applied,
// beyond what its file already says as written, each reported once.

type Node = SchemaNode;
type Path = (string | number)[];

export type PathPart = VariableMutationOperation["path"][number];

/** What one part of an operation's path reaches in a value, or undefined when it reaches nothing. */
export function step(current: unknown, part: PathPart): unknown {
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

export function readable(path: VariableMutationOperation["path"], upTo: number): string {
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

/** A copy of the root with the node at a path replaced, so the whole file can be validated. */
export function withNode(root: unknown, path: Path, node: unknown): unknown {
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

export interface Written {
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

interface ResolvedCheckOptions {
  schemasByKey: Record<string, Schema>;
  /** The schema files' own Zod, which every resolved and mutated schema must pass. */
  schemaZodSchema: z.ZodTypeAny;
  readOther?: ReadOther;
}

/** The checks of one schema file's resolved and mutated forms, adding to `findings`. */
export function createResolvedChecks(
  root: SchemaNode,
  options: ResolvedCheckOptions,
  findings: MutationFinding[],
) {
  const { schemasByKey, schemaZodSchema } = options;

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
    return (
      node: unknown,
      path: Path,
      steps: { operation: VariableMutationOperation }[],
    ): Written => {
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

  return { validate, asWritten };
}
