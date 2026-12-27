import type { EntityReference, EntityType, InstructionsResponse } from "@featurevisor/types";

/** What an issue may say beyond its code and message */
type IssueExtra = {
  path?: string;
  file?: string;
  line?: number;
  column?: number;
  hint?: string;
  details?: Record<string, unknown>;
} & { [K in EntityType]?: string };

/** What an error says, whatever was thrown */
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A text with a full stop, for another sentence to follow it */
export const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** A problem with a stable code, which ends the instruction it happens in */
export class InstructionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly extra: IssueExtra = {},
  ) {
    super(message);
    this.name = "InstructionError";
  }
}

/** The response to a request before any of it has run */
export const unanswered = (dryRun = false): InstructionsResponse => ({
  version: 1,
  ok: false,
  dryRun,
  written: false,
  results: [],
  changes: [],
  errors: [],
  warnings: [],
});

/** The response to what is no request, or to one that nothing could run */
export const refused = (message: string, code = "invalid_request"): InstructionsResponse => ({
  ...unanswered(),
  errors: [{ code, message }],
});

/** `{ "feature": "checkout" }`, the way instructions name a definition */
export function reference(type: EntityType, key: string) {
  return { [type]: key } as EntityReference;
}

/** A kind of definition in the plural */
export const plural = (type: string) => (type === "query" ? "queries" : `${type}s`);

/** `1 error`, or `2 errors` */
export const count = (number: number, name: string) =>
  `${number} ${number === 1 ? name : plural(name)}`;

/** A kind of definition, for messages, where a feature has variables of its own */
export const kindName = (type: EntityType) => (type === "variable" ? "global variable" : type);

/** `feature "checkout"`, for messages, or `Feature "checkout"` to start one */
export function describe(type: EntityType, key: string, start = false) {
  const text = `${kindName(type)} "${key}"`;
  return start ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** A definition that does not exist, with a hint of one that does */
export function notFound(type: EntityType, key: string, suggestion = "") {
  return new InstructionError(
    "not_found",
    `${describe(type, key, true)} does not exist.${suggestion}`,
    reference(type, key),
  );
}
