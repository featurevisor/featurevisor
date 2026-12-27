import type { Schema } from "@featurevisor/types";
import { BESIDE_REFERENCE } from "@featurevisor/schemas/internal";

import {
  ABOUT_KEYS,
  forEachSchemaChild,
  isSchemaNode,
  resolveSchemaNode,
  type SchemaNode,
} from "../schemaNodes";

type Path = (string | number)[];

export interface RuleFinding {
  path: Path;
  message: string;
  code?: string;
  warning?: boolean;
}

/**
 * The types each rule reads a value of. `@featurevisor/schemas` reads only the
 * rules of a node's own type, so one beside another type does nothing. The rest
 * of the keywords that go with a type, such as `exclusiveMinimum`, are newer
 * and an error there.
 */
const RULE_TYPES: Readonly<Record<string, readonly string[]>> = {
  minLength: ["string"],
  maxLength: ["string"],
  pattern: ["string"],
  minimum: ["integer", "number"],
  maximum: ["integer", "number"],
  items: ["array"],
  minItems: ["array"],
  maxItems: ["array"],
  uniqueItems: ["array"],
  properties: ["object"],
  required: ["object"],
  additionalProperties: ["object"],
};

/**
 * Whether a field is a box, which form data reads as `false` when it is left
 * unticked, rather than as missing, as `@featurevisor/schemas` renders it:
 * `type: boolean`, or a choice of one boolean, such as `const: true`, through
 * references and a nullable field's other branch. A choice of both `true`
 * and `false` is a question, which stays missing until it is answered.
 */
function isBox(
  node: unknown,
  schemasByKey: Record<string, Schema>,
  seen: readonly string[] = [],
): boolean {
  if (!isSchemaNode(node)) return false;
  if (typeof node.schema === "string") {
    if (seen.includes(node.schema)) return false;
    return isBox(schemasByKey[node.schema], schemasByKey, [...seen, node.schema]);
  }
  const branches = Array.isArray(node.oneOf) ? node.oneOf : undefined;
  const values = Array.isArray(node.enum)
    ? node.enum
    : "const" in node
      ? [node.const]
      : branches?.every((branch) => isSchemaNode(branch) && "const" in branch)
        ? branches.map((branch) => (branch as SchemaNode).const)
        : undefined;
  if (values)
    return (
      values.some((value) => typeof value === "boolean") &&
      values.every((value) => typeof value === "boolean" || value === null) &&
      !(values.includes(true) && values.includes(false))
    );
  if (branches) {
    const others = branches.filter((branch) => !(isSchemaNode(branch) && branch.const === null));
    return others.length === 1 && isBox(others[0], schemasByKey, seen);
  }
  return node.type === "boolean";
}

/** The keywords a `oneOf` beside them reads nothing of, which its branches hold. */
const BRANCH_RULES = [
  "type",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
];

/** Whether every value a schema can take is of a type, as far as its rules tell. */
function takesOnly(
  node: unknown,
  type: string,
  schemasByKey: Record<string, Schema>,
  seen: readonly unknown[] = [],
): boolean {
  const rules = resolveSchemaNode(node, schemasByKey);
  // One that leads nowhere, or back to itself, is reported as that.
  if (!rules || seen.includes(rules)) return true;
  if (Array.isArray(rules.oneOf))
    return rules.oneOf.every((branch) => takesOnly(branch, type, schemasByKey, [...seen, rules]));
  const of = (value: unknown) =>
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  const is = (value: unknown) =>
    type === "integer" ? Number.isInteger(value) : of(value) === type;
  if ("const" in rules) return is(rules.const);
  if (typeof rules.type === "string")
    return rules.type === type || (type === "number" && rules.type === "integer");
  return Array.isArray(rules.enum) ? rules.enum.every(is) : true;
}

/**
 * Rules written beside a `oneOf`, which judges a value by the branch it matches
 * alone. A `type` every branch keeps to says nothing wrong, so it passes, as do
 * the rules another warning already says do nothing beside that `type`.
 */
function findIgnoredByOneOf(
  node: SchemaNode,
  path: Path,
  schemasByKey: Record<string, Schema>,
): RuleFinding | undefined {
  const { oneOf, type } = node;
  if (!Array.isArray(oneOf)) return undefined;
  const ignored = BRANCH_RULES.filter((rule) => {
    if (node[rule] === undefined) return false;
    if (rule === "type")
      return (
        typeof type !== "string" || !oneOf.every((branch) => takesOnly(branch, type, schemasByKey))
      );
    return typeof type !== "string" || !RULE_TYPES[rule] || RULE_TYPES[rule].includes(type);
  });
  if (ignored.length === 0) return undefined;
  const many = ignored.length > 1;
  return {
    path: [...path, ignored[0]],
    message: `${listNames(ignored)} beside \`oneOf\` ${many ? "do" : "does"} nothing, since a value is judged by the branch it matches. Move ${many ? "them" : "it"} into the branches ${many ? "they are" : "it is"} meant for, or remove ${many ? "them" : "it"}.`,
    code: "rule_without_effect",
    warning: true,
  };
}

/** The same warnings for a whole schema, such as a variable's, which is checked for nothing else here. */
export function getOneOfRuleFindings(
  node: unknown,
  schemasByKey: Record<string, Schema>,
  path: Path = [],
): RuleFinding[] {
  if (!isSchemaNode(node)) return [];
  const found = findIgnoredByOneOf(node, path, schemasByKey);
  const findings = found ? [found] : [];
  forEachSchemaChild(node, (child, parts) =>
    findings.push(...getOneOfRuleFindings(child, schemasByKey, [...path, ...parts])),
  );
  return findings;
}

/** What an `enum` without a value says, which several mutations can leave between them. */
export const NO_CHOICE = "`enum` lists no value, so nothing passes.";

const list = (types: readonly string[]) => types.map((type) => `\`type: ${type}\``).join(" or ");
const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** Names as a sentence lists them, such as "`a`, `b` and `c`". */
function listNames(names: string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length > 1
    ? `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`
    : quoted[0];
}

/** What a branch says of a value, without what it says about it, as text to compare. */
function rulesText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(rulesText).join()}]`;
  if (!isSchemaNode(value)) return JSON.stringify(value) ?? "undefined";
  const keys = Object.keys(value)
    .filter((key) => !["description", "annotations", "messages"].includes(key))
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${rulesText(value[key])}`).join()}}`;
}

/** Whether a branch takes every whole number, beside one that takes nothing else. */
function takesWhatIntegersAre(branch: unknown, other: unknown): boolean {
  return (
    isSchemaNode(branch) &&
    isSchemaNode(other) &&
    other.type === "integer" &&
    rulesText(branch) === rulesText({ type: "number" })
  );
}

/** A text choice or constant that `trim` leaves nothing to match, since it has white space around it. */
function untrimmed(node: SchemaNode): [unknown, Path][] {
  if (node.trim !== true) return [];
  const literals: [unknown, Path][] = [
    ...(Array.isArray(node.enum) ? node.enum : []).map(
      (value, index) => [value, ["enum", index]] as [unknown, Path],
    ),
    ...(node.const === undefined ? [] : ([[node.const, ["const"]]] as [unknown, Path][])),
  ];
  return literals.filter(([value]) => typeof value === "string" && value !== value.trim());
}

/**
 * Where a schema asks a value to hold itself without end, through keys it
 * requires, lists that cannot be empty and references, so no value is finite
 * enough to pass. A `oneOf` lets it stop unless every branch goes on.
 */
function findEndlessRule(
  node: unknown,
  schemasByKey: Record<string, Schema>,
  through: readonly string[],
  path: Path = [],
): { path: Path; key: string } | undefined {
  if (!isSchemaNode(node)) return undefined;
  if (typeof node.schema === "string") {
    const key = node.schema;
    // One that comes back without starting here is that other schema's own to report.
    if (through.includes(key)) return key === through[0] ? { path, key } : undefined;
    const found = findEndlessRule(schemasByKey[key], schemasByKey, [...through, key]);
    return found && { path, key: found.key };
  }
  if (Array.isArray(node.oneOf)) {
    const found = node.oneOf.map((branch, index) =>
      findEndlessRule(branch, schemasByKey, through, [...path, "oneOf", index]),
    );
    return found.length > 0 && found.every(Boolean) ? found[0] : undefined;
  }
  if (node.type === "array" && typeof node.minItems === "number" && node.minItems > 0)
    return findEndlessRule(node.items, schemasByKey, through, [...path, "items"]);
  if (!isSchemaNode(node.properties) || !Array.isArray(node.required)) return undefined;
  for (const key of node.required) {
    const field = typeof key === "string" ? node.properties[key] : undefined;
    if (isSchemaNode(field) && field.excluded === true) continue;
    const found = findEndlessRule(field, schemasByKey, through, [...path, "properties", key]);
    if (found) return found;
  }
  return undefined;
}

/**
 * Rules of a schema that pass every other check and still do nothing, which
 * are warnings, or that no value can meet, which are errors. `key` is the
 * schema's own, to find one that asks for itself without end, unless its
 * references loop at one value, which is said already.
 */
export function getSchemaRuleFindings(
  root: unknown,
  schemasByKey: Record<string, Schema>,
  key?: string,
): RuleFinding[] {
  const findings: RuleFinding[] = [];
  const idle = (path: Path, message: string) =>
    findings.push({ path, message, code: "rule_without_effect", warning: true });

  const visit = (node: unknown, path: Path) => {
    if (!isSchemaNode(node)) return;
    // Beside a reference the rules are the referenced schema's, so only what a use of it can say counts.
    if (typeof node.schema === "string") {
      const ignored = Object.keys(node).filter(
        (name) =>
          node[name] !== undefined &&
          !BESIDE_REFERENCE.includes(name) &&
          !ABOUT_KEYS.includes(name),
      );
      if (ignored.length > 0) {
        idle(
          [...path, ignored[0]],
          `${listNames(ignored)} beside \`schema\` ${ignored.length > 1 ? "do" : "does"} nothing, since the rules are those of schema \`${node.schema}\`.`,
        );
      }
    }
    const ignoredByOneOf = findIgnoredByOneOf(node, path, schemasByKey);
    if (ignoredByOneOf) findings.push(ignoredByOneOf);
    const { type } = node;
    if (typeof type === "string")
      for (const [rule, types] of Object.entries(RULE_TYPES))
        if (node[rule] !== undefined && !types.includes(type))
          idle([...path, rule], `\`${rule}\` goes with ${list(types)}, so it does nothing here.`);

    if (node.const !== undefined && node.enum !== undefined)
      idle([...path, "enum"], "`const` allows one value, so `enum` beside it does nothing.");

    for (const rule of ["required", "enum"]) {
      const listed = node[rule];
      if (!Array.isArray(listed)) continue;
      const texts = listed.map(rulesText);
      listed.forEach((value, index) => {
        if (texts.indexOf(texts[index]) !== index)
          idle([...path, rule, index], `\`${show(value)}\` is listed twice.`);
      });
    }
    // A box is always in what a form posts, so it brings its keys whether it is ticked or not.
    if (isSchemaNode(node.dependentRequired) && isSchemaNode(node.properties))
      for (const [trigger, brings] of Object.entries(node.dependentRequired)) {
        if (!isBox(node.properties[trigger], schemasByKey) || !Array.isArray(brings)) continue;
        findings.push({
          path: [...path, "dependentRequired", trigger],
          message: `\`${trigger}\` is a box, and form data reads one left unticked as \`false\`, which is a value, so \`dependentRequired\` asks every form posted for ${listNames(brings.map(show))}. Require ${brings.length > 1 ? "them" : "it"} in a mutation whose conditions are \`input('${trigger}') == true\` instead.`,
          code: "dependent_required_boolean",
          warning: true,
        });
      }

    if (Array.isArray(node.enum) && node.enum.length === 0)
      findings.push({
        path: [...path, "enum"],
        message: NO_CHOICE,
      });

    for (const [value, at] of untrimmed(node))
      findings.push({
        path: [...path, ...at],
        message: `\`trim\` reads text without the white space around it, so ${JSON.stringify(value)} never matches. Write it without.`,
      });

    if (Array.isArray(node.oneOf)) {
      const branches = node.oneOf;
      const texts = branches.map(rulesText);
      branches.forEach((branch, index) => {
        const same = texts.indexOf(texts[index]);
        // Two choices of one constant are said to be so already.
        if (same !== index && !(isSchemaNode(branch) && branch.const !== undefined))
          findings.push({
            path: [...path, "oneOf", index],
            message: `This branch takes the same values as branch ${same + 1}. \`oneOf\` takes a value that matches exactly one branch, so neither ever passes.`,
          });
        if (branches.some((other) => takesWhatIntegersAre(branch, other)))
          findings.push({
            path: [...path, "oneOf", index],
            message:
              "This branch takes every number, and another takes integers, so an integer matches both. `oneOf` takes a value that matches exactly one branch. Use `type: number` alone.",
          });
      });
    }
    forEachSchemaChild(node, (child, parts) => visit(child, [...path, ...parts]));
    // A vocabulary is a schema too, of what annotations and choices can have.
    for (const key of ["annotationsSchema", "optionSchema"]) visit(node[key], [...path, key]);
  };
  visit(root, []);

  const endless = key === undefined ? undefined : findEndlessRule(root, schemasByKey, [key]);
  if (endless)
    findings.push({
      path: endless.path,
      message: `Nothing passes this: each value must hold another of schema "${endless.key}", and so on without end. Leave it out of \`required\`, or let its list be empty.`,
    });
  return findings;
}
