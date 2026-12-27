import type { Schema } from "@featurevisor/types";

import { SCHEMA_ISSUE_PARAMS, withOpenKey } from "../linter/schema";
import { getSchemaMessages, getSchemaTitles } from "../schemaMessages";
import {
  CLI_COLOR_CYAN,
  CLI_FORMAT_BOLD,
  CLI_FORMAT_GREEN,
  CLI_FORMAT_YELLOW,
  colorize,
} from "../tester/cliFormat";

/** One message or title as the listing prints it, in JSON too. */
export interface ListedSchemaMessage {
  schema: string;
  /** The field it words, such as `guests[].email`, or "" for the whole value. */
  field: string;
  /** The code of the issue it words, or `title` for a title. */
  code: string;
  /** The value of the choice a title names. */
  choice?: string;
  entry?: string;
  mutation?: string;
  /** The environments whose lists hold it, where a schema has a list for each. */
  environments?: string[];
  message: string;
  /** The params it may use as placeholders. */
  params: string[];
}

/**
 * Every message of the given schemas, then every title, since a project writes
 * both as text or as keys, once where several environments hold the same.
 */
export function listSchemaMessages(schemas: (Schema & { key: string })[]): ListedSchemaMessage[] {
  const listed: ListedSchemaMessage[] = [];
  const schemasByKey = Object.fromEntries(schemas.map((schema) => [schema.key, schema]));
  for (const schema of schemas) {
    const byIdentity = new Map<string, ListedSchemaMessage>();
    const add = (item: ListedSchemaMessage, environment: string | undefined) => {
      const { field, code, choice, entry, mutation, message, params } = item;
      const identity = JSON.stringify([field, code, choice, entry, mutation, message, params]);
      const same = byIdentity.get(identity);
      if (same) {
        if (environment !== undefined && same.environments) same.environments.push(environment);
        return;
      }
      if (environment !== undefined) item.environments = [environment];
      // Environments come before the message, as they always have in JSON.
      const { message: text, params: names, ...rest } = item;
      const ordered = { ...rest, message: text, params: names };
      byIdentity.set(identity, ordered);
      listed.push(ordered);
    };
    for (const found of getSchemaMessages(schema)) {
      const { field, code, entry, mutation, environment, message } = found;
      const own = SCHEMA_ISSUE_PARAMS[code] || [];
      const params = [...(field.endsWith("*") ? withOpenKey(own) : own), ...(found.params || [])];
      add(
        {
          schema: schema.key,
          field,
          code,
          ...(entry === undefined ? {} : { entry }),
          ...(mutation === undefined ? {} : { mutation }),
          message,
          params,
        },
        environment,
      );
    }
    for (const { field, choice, mutation, environment, title } of getSchemaTitles(
      schema,
      schemasByKey,
    )) {
      add(
        {
          schema: schema.key,
          field,
          code: "title",
          ...(choice === undefined ? {} : { choice }),
          ...(mutation === undefined ? {} : { mutation }),
          message: title,
          params: [],
        },
        environment,
      );
    }
  }
  return listed;
}

/** "3 messages and 1 title", leaving out a kind there is none of. */
function countText(listed: ListedSchemaMessage[]): string {
  const titles = listed.filter((item) => item.code === "title").length;
  const messages = listed.length - titles;
  return [
    [messages, "message", "messages"],
    [titles, "title", "titles"],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
    .join(" and ");
}

export function printSchemaMessages(
  schemas: (Schema & { key: string })[],
  options: { json?: boolean; pretty?: boolean },
): void {
  const messages = listSchemaMessages(schemas);
  if (options.json) {
    console.log(options.pretty ? JSON.stringify(messages, null, 2) : JSON.stringify(messages));
    return;
  }
  if (messages.length === 0) {
    console.log(CLI_FORMAT_YELLOW, "No messages or titles found.");
    return;
  }

  console.log("");
  console.log(CLI_FORMAT_BOLD, "Messages and titles");
  let schema: string | undefined;
  for (const item of messages) {
    if (item.schema !== schema) {
      schema = item.schema;
      console.log("");
      console.log(`  ${colorize("•", CLI_COLOR_CYAN)} ${schema}`);
    }
    const origin = [
      item.mutation === undefined ? "" : `set by ${item.mutation}`,
      item.environments ? `in ${item.environments.join(", ")}` : "",
    ].filter(Boolean);
    const label =
      item.code === "title" && item.choice !== undefined
        ? `title of ${item.choice}`
        : (item.entry ?? item.code);
    console.log("");
    console.log(
      `    ${item.field || "(the whole value)"}  ${colorize(label, CLI_COLOR_CYAN)}${
        origin.length > 0 ? `  ${origin.join(", ")}` : ""
      }`,
    );
    console.log(`    ${item.message}`);
    // A title is no template, so it has no params to show.
    if (item.code !== "title")
      console.log(`    Params: ${item.params.map((param) => `{${param}}`).join(" ")}`);
  }
  const schemaCount = new Set(messages.map((item) => item.schema)).size;
  console.log("");
  console.log(
    CLI_FORMAT_GREEN,
    `Found ${countText(messages)} in ${schemaCount} ${schemaCount === 1 ? "schema" : "schemas"}.`,
  );
}
