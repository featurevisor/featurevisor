import type { SchemaMessages } from "@featurevisor/types";

import type {
  CodeMessages,
  FieldMessages,
  IssueCode,
  Message,
  MessageInfo,
  PathKey,
} from "./types.js";
import { formatPath, ownValue, parsePath, setOwn } from "./paths.js";

/**
 * Messages from a schema's `messages` that can word issues below `base`, the
 * length of the message path where the node carrying them sits.
 */
export interface MessageScope {
  readonly messages: SchemaMessages;
  readonly base: number;
}

/** Where an issue's message is looked for: the field's message path, and the schema messages around it. */
export interface MessageLookup {
  /** Keys, with `"[]"` for array items and `"*"` for the values of an open object. */
  readonly mpath: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<MessageScope>;
  /** The field's `title` annotation, which every issue about the field carries in its params. */
  readonly title?: string;
  /** For a list's item without a title of its own, the list's, which its issues carry instead. */
  readonly listTitle?: string;
  /** An issue entry's `message`, the field's own, which the schema's scopes can replace. */
  readonly own?: string;
}

/** What wording an instance and a form bring, for one validation. */
export interface MessageSources {
  readonly form?: FieldMessages;
  readonly app?: CodeMessages;
  readonly info: MessageInfo;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A form's messages with every key that holds a map read as a field path, kept per messages object. */
const nestedForms = new WeakMap<object, Record<string, unknown>>();

/**
 * A form's messages in the nested shape a schema's `messages` has. A key that
 * holds a map is a field path, read as `field` reads one, so `"address.city"`
 * and `{ address: { city: ... } }` say the same, and an item is `[]` at any
 * index. A key that holds a message is an issue code.
 */
export function nestFormMessages(messages: unknown): FieldMessages | undefined {
  if (!isMap(messages)) return undefined;
  let nested = nestedForms.get(messages);
  if (!nested) nestedForms.set(messages, (nested = nest(messages, {})));
  return nested as FieldMessages;
}

function nest(
  messages: Record<string, unknown>,
  into: Record<string, unknown>,
): Record<string, unknown> {
  for (const key of Object.keys(messages)) {
    const value = messages[key];
    if (!isMap(value)) {
      setOwn(into, key, value);
      continue;
    }
    let at = into;
    const parts =
      key === "[]" || key === "*"
        ? [key]
        : parsePath(key).map((step) =>
            step.kind === "key" ? step.key : step.kind === "values" ? "*" : "[]",
          );
    for (const part of parts) {
      let next = ownValue(at, part);
      if (!isMap(next)) setOwn(at, part, (next = {}));
      at = next as Record<string, unknown>;
    }
    nest(value, at);
  }
  return into;
}

/** The map of messages a path leads to, through own keys only. */
function navigate(
  messages: unknown,
  steps: ReadonlyArray<string>,
  from = 0,
): Record<string, unknown> | undefined {
  let node = messages;
  for (let index = from; index < steps.length; index++) {
    if (!isMap(node)) return undefined;
    node = ownValue(node, steps[index]);
  }
  return isMap(node) ? node : undefined;
}

function formatParam(value: unknown): string {
  if (Array.isArray(value)) return value.map(formatParam).join(", ");
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean" || value === null)
    return String(value);
  return JSON.stringify(value);
}

/** Fills `{name}` from params. Lists are joined with commas, and `{{` and `}}` write literal braces. */
export function fillTemplate(template: string, params: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{\{|\}\}|\{([^{}]*)\}/g, (match, name: string | undefined) => {
    if (match === "{{") return "{";
    if (match === "}}") return "}";
    return formatParam(ownValue(params, name as string));
  });
}

/** What a message says, or undefined for a function that answers no text, which the next message then words. */
function apply(
  message: Message,
  params: Readonly<Record<string, unknown>>,
  info: MessageInfo,
): string | undefined {
  if (typeof message !== "function") return fillTemplate(message, params);
  const said: unknown = message(params, info);
  return typeof said === "string" ? said : undefined;
}

const TYPE_NAMES: Record<string, string> = {
  string: "a string",
  integer: "an integer",
  number: "a number",
  boolean: "a boolean",
  object: "an object",
  array: "an array",
  primitive: "a string, number, boolean or null",
};

const FORMATS: Record<string, string> = {
  date: "a date such as 2026-01-31",
  "date-time": "a timestamp such as 2026-01-31T09:00:00Z",
  semver: "a version such as 1.2.3",
};

function subject(path: ReadonlyArray<PathKey>): string {
  return path.length === 0 ? "Value" : `Value at ${JSON.stringify(formatPath(path))}`;
}

function characters(count: unknown): string {
  return count === 1 ? "character" : "characters";
}

function items(count: unknown): string {
  return count === 1 ? "item" : "items";
}

/**
 * The choices an `enum` names, or undefined for none, as for an option source
 * or a list read from a table with no entry: their titles when every one has
 * one, since those are what a person picks from.
 */
function choices(params: Readonly<Record<string, unknown>>): string | undefined {
  const listed = (params.titles || params.options) as unknown[] | undefined;
  return listed && listed.length > 0
    ? listed
        .map((option) => (typeof option === "string" ? option : JSON.stringify(option)))
        .join(", ")
    : undefined;
}

/** What a value of each type is to someone filling in a form. */
const KINDS: Record<string, string> = {
  string: "text",
  integer: "a whole number",
  number: "a number",
  boolean: "yes or no",
};

/**
 * The default wording for a field that has a title: what is wrong, in the words
 * of the form it is in. What was found stays in the issue's params, since
 * whoever typed it can see it.
 */
function titledMessage(
  title: string,
  code: IssueCode,
  params: Readonly<Record<string, unknown>>,
): string | undefined {
  switch (code) {
    case "type": {
      const kind = ownValue(KINDS, params.type as string);
      return kind ? `${title} must be ${kind}.` : `${title} is not valid.`;
    }
    case "const":
      // A box that has to be ticked.
      return params.const === true
        ? `${title} is required.`
        : `${title} must be ${formatParam(params.const)}.`;
    case "enum":
      return choices(params)
        ? `${title} must be one of ${choices(params)}.`
        : `${title} is not one of its choices.`;
    case "minimum":
      return `${title} must be at least ${params.minimum}.`;
    case "maximum":
      return `${title} must be at most ${params.maximum}.`;
    case "exclusiveMinimum":
      return `${title} must be more than ${params.exclusiveMinimum}.`;
    case "exclusiveMaximum":
      return `${title} must be less than ${params.exclusiveMaximum}.`;
    case "multipleOf":
      return `${title} must be a multiple of ${params.multipleOf}.`;
    case "minLength":
      return `${title} must be at least ${params.minLength} ${characters(params.minLength)} long.`;
    case "maxLength":
      return `${title} must be at most ${params.maxLength} ${characters(params.maxLength)} long.`;
    case "pattern":
      return `${title} is not in the expected format.`;
    case "format":
      return `${title} must be ${ownValue(FORMATS, params.format as string)}.`;
    case "minItems":
      return `${title} must have at least ${params.minItems} ${items(params.minItems)}.`;
    case "maxItems":
      return `${title} must have at most ${params.maxItems} ${items(params.maxItems)}.`;
    case "uniqueItems":
      return `${title} must not have the same item twice.`;
    case "required":
      return `${title} is required.`;
    case "oneOf":
    case "refine":
      return `${title} is not valid.`;
    case "refineError":
      return `${title} could not be checked.`;
    default:
      return undefined;
  }
}

/**
 * The default wording of each issue: a titled field's own, or else lint's
 * English, which names the path and what was found for whoever wrote the code.
 */
function defaultMessage(
  code: IssueCode,
  params: Readonly<Record<string, unknown>>,
  { path, mpath }: MessageLookup & { readonly path: ReadonlyArray<PathKey> },
): string {
  // A schema's own title names the whole form, not a field in it.
  const { title } = params;
  const titled =
    mpath.length > 0 && typeof title === "string" ? titledMessage(title, code, params) : undefined;
  if (titled !== undefined) return titled;
  const at = subject(path);
  switch (code) {
    case "type":
      return `${at} must be ${ownValue(TYPE_NAMES, params.type as string) || String(params.type)} (got ${params.received}).`;
    case "const":
      return `${at} must equal ${JSON.stringify(params.const)}.`;
    case "enum":
      return choices(params)
        ? `${at} must be one of ${choices(params)}.`
        : `${at} is not one of its choices.`;
    case "minimum":
      return `${at} must be at least ${params.minimum} (got ${params.value}).`;
    case "maximum":
      return `${at} must be at most ${params.maximum} (got ${params.value}).`;
    case "exclusiveMinimum":
      return `${at} must be more than ${params.exclusiveMinimum} (got ${params.value}).`;
    case "exclusiveMaximum":
      return `${at} must be less than ${params.exclusiveMaximum} (got ${params.value}).`;
    case "multipleOf":
      return `${at} must be a multiple of ${params.multipleOf} (got ${params.value}).`;
    case "minLength":
      return `${at} must be at least ${params.minLength} ${characters(params.minLength)} long (got ${params.length}).`;
    case "maxLength":
      return `${at} must be at most ${params.maxLength} ${characters(params.maxLength)} long (got ${params.length}).`;
    case "pattern":
      return `${at} does not match the expected pattern.`;
    case "format":
      return `${at} must be ${ownValue(FORMATS, params.format as string)}.`;
    case "minItems":
      return `${at} must have at least ${params.minItems} ${items(params.minItems)} (got ${params.count}).`;
    case "maxItems":
      return `${at} must have at most ${params.maxItems} ${items(params.maxItems)} (got ${params.count}).`;
    case "uniqueItems":
      return `${at} must not repeat items (item ${params.index} repeats an earlier one).`;
    case "required":
      return `${at} is required.`;
    case "additionalProperties":
      return `${at} is not allowed.`;
    case "oneOf":
      return params.matches === 0
        ? `${at} does not match any of the allowed shapes.`
        : `${at} must match exactly one of the allowed shapes (matched ${params.matches}).`;
    case "refine":
      return `${at} is not valid.`;
    case "refineError":
      return `${at} could not be checked.`;
    case "schemaNotFound":
      return params.field
        ? `Field ${JSON.stringify(params.field)} was not found in schema ${JSON.stringify(params.schema)}.`
        : `Schema ${JSON.stringify(params.schema)} was not found.`;
  }
}

/** Any wording fits an issue whose choices are listed. */
const fitsAny = () => true;

/** An option source's `enum` names no list, so a wording that fills one in does not fit. */
const fitsListless = (message: unknown) =>
  typeof message !== "string" || !/\{(options|titles)\}/.test(message);

/**
 * The message an issue carries, the first of: the form's message for the
 * field, the schema's from the outside in, the application's for the code, and
 * the default, in a titled field's own words. A message is for the field it
 * names, never for fields inside it.
 */
export function chooseMessage(
  code: IssueCode,
  params: Readonly<Record<string, unknown>>,
  /** The issue's path, for the default wording, and where its message is looked for. */
  at: MessageLookup & { readonly path: ReadonlyArray<PathKey> },
  sources: MessageSources,
  /** A check in code's own message, which wins over every other. */
  ownMessage?: string,
): string {
  if (ownMessage !== undefined) return fillTemplate(ownMessage, params);
  const { mpath, scopes } = at;
  // An option source's `enum` names no list, so a wording that fills one in is passed over.
  const listless =
    code === "enum" &&
    ownValue(params, "options") === undefined &&
    ownValue(params, "titles") === undefined;
  const fits = listless ? fitsListless : fitsAny;

  const formMessages = navigate(sources.form, mpath);
  const form = formMessages && ownValue(formMessages, code);
  if ((typeof form === "string" || typeof form === "function") && fits(form)) {
    const said = apply(form as Message, params, sources.info);
    if (said !== undefined) return said;
  }

  for (const scope of scopes) {
    if (scope.base > mpath.length) continue;
    const scopeMessages = navigate(scope.messages, mpath, scope.base);
    const schemaMessage = scopeMessages && ownValue(scopeMessages, code);
    if (typeof schemaMessage === "string" && fits(schemaMessage))
      return fillTemplate(schemaMessage, params);
  }
  if (at.own !== undefined && fits(at.own)) return fillTemplate(at.own, params);

  // Only text or a function words an issue, as for a form's own messages.
  const app = sources.app && ownValue(sources.app, code);
  if ((typeof app === "string" || typeof app === "function") && fits(app)) {
    const said = apply(app as Message, params, sources.info);
    if (said !== undefined) return said;
  }

  return defaultMessage(code, params, at);
}
