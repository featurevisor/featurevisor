import type {
  EntityType,
  InstructionIssue,
  InstructionOp,
  InstructionsRequest,
} from "@featurevisor/types";

import { suggestKey } from "../linter/diagnostics";
import { formatPointer, isObject, own, parsePointer, PointerError } from "./pointer";

/**
 * Reading a request. One table of operations says what each instruction takes, so checking a
 * request and describing what this version can do never disagree.
 */

export const ENTITY_TYPES: readonly EntityType[] = [
  "attribute",
  "segment",
  "feature",
  "variable",
  "schema",
  "target",
  "test",
  "scenario",
  "query",
];

type Field =
  | "string"
  | "boolean"
  | "pointer"
  | "value"
  | "patch"
  | "context"
  | "types"
  | "globs"
  | "where";

interface OperationSpec {
  /** Whether the instruction names one definition, and which kinds it may name */
  entity?: "required" | "optional" | "feature or variable";
  fields?: Record<string, Field>;
  required?: string[];
}

export const OPERATIONS: Record<InstructionOp, OperationSpec> = {
  describe: {},
  list: { fields: { type: "types", keys: "globs", where: "where", values: "boolean" } },
  read: { entity: "required", fields: { path: "pointer" } },
  references: { entity: "required" },
  lint: { entity: "optional" },
  evaluate: {
    entity: "feature or variable",
    fields: { context: "context", environment: "string", target: "string" },
  },
  create: { entity: "required", fields: { value: "value" }, required: ["value"] },
  replace: {
    entity: "required",
    fields: { value: "value", ifMatch: "string" },
    required: ["value"],
  },
  update: {
    entity: "required",
    fields: { patch: "patch", ifMatch: "string" },
    required: ["patch"],
  },
  delete: { entity: "required", fields: { ifMatch: "string" } },
  rename: {
    entity: "required",
    fields: { to: "string", updateReferences: "boolean", ifMatch: "string" },
    required: ["to"],
  },
  copy: { entity: "required", fields: { to: "string", ifMatch: "string" }, required: ["to"] },
};

export const OPS = Object.keys(OPERATIONS) as InstructionOp[];

const REQUEST_FIELDS = ["version", "instructions", "dryRun", "set", "ifMatch"];
const PATCH_FIELDS: Record<string, string[]> = {
  add: ["path", "value"],
  remove: ["path"],
  replace: ["path", "value"],
  move: ["from", "path"],
  copy: ["from", "path"],
  test: ["path", "value"],
};
const PATCH_OPS = Object.keys(PATCH_FIELDS);

/** The kind and key an instruction names, if it names one */
export function entityOf(instruction: object): { type: EntityType; key: string } | undefined {
  for (const type of ENTITY_TYPES) {
    const key = (instruction as Record<string, unknown>)[type];
    if (typeof key === "string") return { type, key };
  }
  return undefined;
}

export class RequestError extends Error {
  constructor(readonly issues: InstructionIssue[]) {
    super(issues.map((issue) => issue.message).join("\n"));
    this.name = "RequestError";
  }
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

type Path = (string | number)[];

/**
 * The request an input stands for. A list of instructions, or a single instruction, is short for
 * a request with just those instructions.
 */
export function asRequest(input: unknown): unknown {
  if (Array.isArray(input)) return { instructions: input };
  if (isObject(input) && own(input, "op") && !own(input, "instructions")) {
    return { instructions: [input] };
  }
  return input;
}

/** Checks a request, and returns it with its defaults. Throws RequestError with every problem. */
export function readRequest(input: unknown): InstructionsRequest & { version: 1 } {
  const issues: InstructionIssue[] = [];
  const problem = (path: Path, message: string) =>
    issues.push({ code: "invalid_request", message, path: formatPointer(path) });

  const pointer = (value: unknown, at: Path) => {
    if (typeof value !== "string") {
      return problem(
        at,
        `A path is a JSON Pointer string, such as "/rules", not ${typeName(value)}.`,
      );
    }
    try {
      parsePointer(value);
    } catch (error) {
      if (!(error instanceof PointerError)) throw error;
      problem(at, error.message);
    }
  };

  const patchOperation = (operation: unknown, at: Path) => {
    if (!isObject(operation)) {
      return problem(at, `A patch operation is an object, not ${typeName(operation)}.`);
    }
    const op = operation.op;
    if (typeof op !== "string" || !PATCH_OPS.includes(op)) {
      return problem(
        [...at, "op"],
        `Unknown patch op ${JSON.stringify(op)}.${typeof op === "string" ? suggestKey(op, PATCH_OPS) : ""} JSON Patch has ${PATCH_OPS.join(", ")}.`,
      );
    }
    const fields = PATCH_FIELDS[op];
    for (const field of Object.keys(operation)) {
      if (field !== "op" && !fields.includes(field)) {
        problem(
          [...at, field],
          `Patch op "${op}" has no field "${field}". It takes ${fields.join(" and ")}.`,
        );
      }
    }
    for (const field of fields) {
      if (!(field in operation)) problem([...at, field], `Patch op "${op}" needs "${field}".`);
      else if (field !== "value") pointer(operation[field], [...at, field]);
    }
  };

  const field = (value: unknown, type: Field, at: Path) => {
    const name = String(at[at.length - 1]);
    switch (type) {
      case "string":
        if (typeof value !== "string" || !value) {
          problem(at, `"${name}" is a non-empty string, not ${typeName(value)}.`);
        }
        return;
      case "boolean":
        if (typeof value !== "boolean")
          problem(at, `"${name}" is true or false, not ${typeName(value)}.`);
        return;
      case "pointer":
        return pointer(value, at);
      case "value":
        if (!isObject(value))
          problem(at, `A definition's value is an object, not ${typeName(value)}.`);
        return;
      case "context":
        if (!isObject(value)) {
          problem(at, `"context" is an object of attribute values, not ${typeName(value)}.`);
        }
        return;
      case "types":
        return (Array.isArray(value) ? value : [value]).forEach((kind, i) => {
          if (typeof kind !== "string" || !ENTITY_TYPES.includes(kind as EntityType)) {
            problem(
              Array.isArray(value) ? [...at, i] : at,
              `Unknown kind ${JSON.stringify(kind)}.${typeof kind === "string" ? suggestKey(kind, [...ENTITY_TYPES]) : ""} The kinds are ${ENTITY_TYPES.join(", ")}.`,
            );
          }
        });
      case "globs": {
        const globs = Array.isArray(value) ? value : [value];
        if (globs.length === 0 || globs.some((glob) => typeof glob !== "string" || !glob)) {
          problem(at, `"keys" is a glob, such as "checkout.*", or a list of them.`);
        }
        return;
      }
      case "where":
        if (!isObject(value)) {
          return problem(
            at,
            `"where" is an object of pointers and values, such as { "/archived": true }.`,
          );
        }
        return Object.keys(value).forEach((key) => pointer(key, [...at, key]));
      case "patch":
        if (!Array.isArray(value) || value.length === 0) {
          return problem(
            at,
            `"patch" is a list of JSON Patch operations, such as { "op": "replace", "path": "/description", "value": "…" }.`,
          );
        }
        return value.forEach((operation, i) => patchOperation(operation, [...at, i]));
    }
  };

  const instruction = (value: unknown, at: Path) => {
    if (!isObject(value)) {
      return problem(at, `An instruction is an object with an "op", not ${typeName(value)}.`);
    }
    const op = value.op;
    if (typeof op !== "string" || !OPS.includes(op as InstructionOp)) {
      return problem(
        [...at, "op"],
        typeof op === "string"
          ? `Unknown op "${op}".${suggestKey(op, OPS) || ` The ops are ${OPS.join(", ")}.`}`
          : `An instruction needs an "op", one of ${OPS.join(", ")}.`,
      );
    }
    const { entity, fields = {}, required = [] } = OPERATIONS[op as InstructionOp];

    const allowed: readonly EntityType[] =
      entity === undefined
        ? []
        : entity === "feature or variable"
          ? ["feature", "variable"]
          : ENTITY_TYPES;
    const named = ENTITY_TYPES.filter((type) => type in value);
    for (const type of named) {
      if (!allowed.includes(type)) {
        problem(
          [...at, type],
          entity === undefined
            ? `"${op}" does not name a definition.`
            : `"${op}" names a feature or a global variable, not a ${type}.`,
        );
      } else if (typeof value[type] !== "string" || !value[type]) {
        problem(
          [...at, type],
          `A ${type} key is a non-empty string, not ${typeName(value[type])}.`,
        );
      }
    }
    const relevant = named.filter((type) => allowed.includes(type));
    if (relevant.length > 1) {
      problem(
        at,
        `An instruction names one definition, but this one names ${relevant.join(" and ")}.`,
      );
    } else if (relevant.length === 0 && entity === "required") {
      problem(
        at,
        `"${op}" names a definition by its kind, such as { "op": "${op}", "feature": "checkout" }.`,
      );
    } else if (relevant.length === 0 && entity === "feature or variable") {
      problem(
        at,
        `"evaluate" names a feature or a global variable, such as { "op": "evaluate", "feature": "checkout" }.`,
      );
    }

    const names = Object.keys(fields);
    for (const key of Object.keys(value)) {
      if (key !== "op" && !ENTITY_TYPES.includes(key as EntityType) && !names.includes(key)) {
        problem(
          [...at, key],
          `"${op}" has no field "${key}".${suggestKey(key, names) || (names.length ? ` It takes ${names.map((name) => `"${name}"`).join(", ")}.` : "")}`,
        );
      }
    }
    for (const [key, type] of Object.entries(fields)) {
      if (key in value) field(value[key], type, [...at, key]);
      else if (required.includes(key)) problem([...at, key], `"${op}" needs "${key}".`);
    }
  };

  const request = asRequest(input);
  if (!isObject(request)) {
    problem(
      [],
      `A request is an object with "instructions", a list of instructions, or one instruction, not ${typeName(input)}.`,
    );
    throw new RequestError(issues);
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_FIELDS.includes(key)) {
      problem([key], `Unknown request field "${key}".${suggestKey(key, REQUEST_FIELDS)}`);
    }
  }
  if (request.version !== undefined && request.version !== 1) {
    problem(
      ["version"],
      `This version of Featurevisor speaks version 1 of instructions, not ${JSON.stringify(request.version)}.`,
    );
  }
  if (request.dryRun !== undefined && typeof request.dryRun !== "boolean") {
    problem(["dryRun"], `"dryRun" is true or false, not ${typeName(request.dryRun)}.`);
  }
  for (const key of ["set", "ifMatch"]) {
    if (request[key] !== undefined && (typeof request[key] !== "string" || !request[key])) {
      problem([key], `"${key}" is a non-empty string, not ${typeName(request[key])}.`);
    }
  }
  const instructions = request.instructions;
  if (!Array.isArray(instructions) || instructions.length === 0) {
    problem(
      ["instructions"],
      Array.isArray(instructions)
        ? `"instructions" is empty. Add at least one, such as { "op": "describe" }.`
        : `A request needs "instructions", a list of instructions.`,
    );
  } else {
    instructions.forEach((item, index) => instruction(item, ["instructions", index]));
  }

  if (issues.length) throw new RequestError(issues);
  return { ...(request as unknown as InstructionsRequest), version: 1 };
}
