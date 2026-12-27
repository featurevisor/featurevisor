import type {
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionOp,
  InstructionsRequest,
} from "@featurevisor/types";

import { suggestKey } from "../linter/suggestKey";
import { PointerError, formatPointer, parsePointer } from "./pointer";
import { isObject, notJson, own, show, typeName } from "./values";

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
  | "text"
  | "boolean"
  | "pointer"
  | "value"
  | "patch"
  | "context"
  | "types"
  | "patterns"
  | "values"
  | "where";

interface OperationSpec {
  /** The kinds of definition the instruction may name, one of which it must unless `optional` */
  entity?: readonly EntityType[];
  optional?: boolean;
  fields?: Record<string, Field>;
  required?: string[];
  /** Fields it takes exactly one of */
  either?: string[];
  /** Whether it changes definitions */
  writes?: boolean;
}

export const OPERATIONS: Record<InstructionOp, OperationSpec> = {
  describe: {},
  list: {
    fields: {
      type: "types",
      keys: "patterns",
      where: "where",
      values: "values",
      references: "boolean",
    },
  },
  read: { entity: ENTITY_TYPES, fields: { path: "pointer", source: "boolean" } },
  references: { entity: ENTITY_TYPES },
  lint: { entity: ENTITY_TYPES, optional: true },
  test: {
    entity: ["segment", "feature", "variable", "schema", "test", "scenario"],
    optional: true,
  },
  evaluate: {
    entity: ["feature", "variable"],
    fields: { context: "context", environment: "string", target: "string" },
  },
  datafile: { fields: { environment: "string", target: "string" } },
  create: {
    entity: ENTITY_TYPES,
    fields: { value: "value", source: "text" },
    either: ["value", "source"],
    writes: true,
  },
  replace: {
    entity: ENTITY_TYPES,
    fields: { value: "value", source: "text", ifMatch: "string" },
    either: ["value", "source"],
    writes: true,
  },
  update: {
    entity: ENTITY_TYPES,
    fields: { patch: "patch", ifMatch: "string" },
    required: ["patch"],
    writes: true,
  },
  delete: { entity: ENTITY_TYPES, fields: { ifMatch: "string" }, writes: true },
  rename: {
    entity: ENTITY_TYPES,
    fields: { to: "string", updateReferences: "boolean", ifMatch: "string" },
    required: ["to"],
    writes: true,
  },
  copy: {
    entity: ENTITY_TYPES,
    fields: { to: "string", ifMatch: "string" },
    required: ["to"],
    writes: true,
  },
};

export const OPS = Object.keys(OPERATIONS) as InstructionOp[];

/** Whether an instruction changes definitions */
export const isWrite = ({ op }: Instruction) => OPERATIONS[op].writes === true;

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

/** The kind and key an instruction names, if it names one. A Target it works in comes after them. */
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

/** The JSON in a request's text. PowerShell starts a file it writes with a byte order mark. */
export const parseRequest = (text: string): unknown => JSON.parse(text.replace(/^\uFEFF/, ""));

/** Checks a request, and returns it with its defaults. Throws RequestError with every problem. */
export function readRequest(input: unknown): InstructionsRequest & { version: 1 } {
  const issues: InstructionIssue[] = [];
  const problem = (path: Path, message: string) => {
    const [field, index] = path;
    const at = field === "instructions" && index !== undefined ? { instruction: +index } : {};
    issues.push({ code: "invalid_request", message, path: formatPointer(path), ...at });
  };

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

  /** Checks that a value is JSON, which a caller in Node may get wrong, and says where it is not */
  const json = (value: unknown, at: Path) => {
    const found = notJson(value);
    if (found) problem([...at, ...found.path], `The value ${found.why}.`);
  };

  const patchOperation = (operation: unknown, at: Path) => {
    if (!isObject(operation)) {
      return problem(at, `A patch operation is an object, not ${typeName(operation)}.`);
    }
    const op = operation.op;
    if (typeof op !== "string" || !PATCH_OPS.includes(op)) {
      return problem(
        [...at, "op"],
        `Unknown patch op ${show(op)}.${typeof op === "string" ? suggestKey(op, PATCH_OPS) : ""} JSON Patch has ${PATCH_OPS.join(", ")}.`,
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
      const given = operation[field];
      if (given === undefined) problem([...at, field], `Patch op "${op}" needs "${field}".`);
      else (field === "value" ? json : pointer)(given, [...at, field]);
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
      case "text":
        if (typeof value !== "string")
          problem(at, `"${name}" is a file's text, not ${typeName(value)}.`);
        return;
      case "boolean":
        if (typeof value !== "boolean")
          problem(at, `"${name}" is true or false, not ${typeName(value)}.`);
        return;
      case "pointer":
        return pointer(value, at);
      case "value":
        if (isObject(value)) return json(value, at);
        return problem(at, `A definition's value is an object, not ${typeName(value)}.`);
      case "context":
        if (isObject(value)) return json(value, at);
        return problem(at, `"context" is an object of attribute values, not ${typeName(value)}.`);
      case "types":
        return (Array.isArray(value) ? value : [value]).forEach((kind, i) => {
          if (typeof kind !== "string" || !ENTITY_TYPES.includes(kind as EntityType)) {
            problem(
              Array.isArray(value) ? [...at, i] : at,
              `Unknown kind ${show(kind)}.${typeof kind === "string" ? suggestKey(kind, [...ENTITY_TYPES]) : ""} The kinds are ${ENTITY_TYPES.join(", ")}.`,
            );
          }
        });
      case "patterns": {
        const patterns = Array.isArray(value) ? value : [value];
        if (!patterns.length || patterns.some((each) => typeof each !== "string" || !each)) {
          problem(at, `"keys" is a pattern, such as "checkout.*", or a list of them.`);
        }
        return;
      }
      case "values":
        if (typeof value === "boolean") return;
        if (!Array.isArray(value) || !value.length) {
          return problem(
            at,
            `"values" is true, or a list of paths such as ["/description", "/archived"].`,
          );
        }
        return Array.from(value).forEach((path, i) => pointer(path, [...at, i]));
      case "where":
        if (!isObject(value)) {
          return problem(
            at,
            `"where" is an object of pointers and values, such as { "/archived": true }.`,
          );
        }
        return Object.entries(value).forEach(([key, expected]) => {
          pointer(key, [...at, key]);
          json(expected, [...at, key]);
        });
      case "patch":
        if (!Array.isArray(value) || value.length === 0) {
          return problem(
            at,
            `"patch" is a list of JSON Patch operations, not ${Array.isArray(value) ? "an empty one" : typeName(value)}. Add one such as { "op": "replace", "path": "/description", "value": "…" }.`,
          );
        }
        return Array.from(value).forEach((operation, i) => patchOperation(operation, [...at, i]));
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
    const {
      entity: allowed = [],
      optional = allowed.length === 0,
      fields = {},
      required = [],
      either = [],
    } = OPERATIONS[op as InstructionOp];

    const names = Object.keys(fields);

    // a target may be a field, as where `evaluate` evaluates, rather than what is named
    const named = ENTITY_TYPES.filter((type) => value[type] !== undefined && !names.includes(type));
    for (const type of named) {
      if (!allowed.includes(type)) {
        problem(
          [...at, type],
          allowed.length === 0
            ? `"${op}" does not name a definition.`
            : `"${op}" does not take a ${type}. The kinds it takes are ${allowed.join(", ")}.`,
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
    } else if (named.length === 0 && !optional) {
      problem(
        at,
        `"${op}" names a definition by its kind, such as { "op": "${op}", "feature": "checkout" }.`,
      );
    }

    for (const key of Object.keys(value)) {
      if (key !== "op" && !ENTITY_TYPES.includes(key as EntityType) && !names.includes(key)) {
        problem(
          [...at, key],
          `"${op}" has no field "${key}".${suggestKey(key, names) || (names.length ? ` It takes ${names.map((name) => `"${name}"`).join(", ")}.` : "")}`,
        );
      }
    }
    for (const [key, type] of Object.entries(fields)) {
      if (value[key] !== undefined) field(value[key], type, [...at, key]);
      else if (required.includes(key)) problem([...at, key], `"${op}" needs "${key}".`);
    }
    const given = either.filter((key) => value[key] !== undefined);
    if (either.length && given.length !== 1) {
      problem(
        at,
        `"${op}" needs ${either.map((key) => `"${key}"`).join(" or ")}${given.length ? ", not both" : ""}.`,
      );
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
      `This version of Featurevisor speaks version 1 of instructions, not ${show(request.version)}.`,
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
    Array.from(instructions).forEach((item, i) => instruction(item, ["instructions", i]));
  }

  if (issues.length) throw new RequestError(issues);
  return { ...(request as unknown as InstructionsRequest), version: 1 };
}
