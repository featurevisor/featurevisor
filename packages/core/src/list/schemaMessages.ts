import type { Schema } from "@featurevisor/types";

import { SCHEMA_ISSUE_PARAMS } from "../linter/schema";
import { getSchemaMessages } from "../schemaMessages";
import {
  CLI_COLOR_CYAN,
  CLI_FORMAT_BOLD,
  CLI_FORMAT_GREEN,
  CLI_FORMAT_YELLOW,
  colorize,
} from "../tester/cliFormat";

/** One message as the listing prints it, in JSON too. */
export interface ListedSchemaMessage {
  schema: string;
  /** The field it words, such as `guests[].email`, or "" for the whole value. */
  field: string;
  code: string;
  entry?: string;
  mutation?: string;
  /** The environments whose lists hold it, where a schema has a list for each. */
  environments?: string[];
  message: string;
  /** The params it may use as placeholders. */
  params: string[];
}

/** Every message of the given schemas, once where several environments hold the same. */
export function listSchemaMessages(schemas: (Schema & { key: string })[]): ListedSchemaMessage[] {
  const listed: ListedSchemaMessage[] = [];
  for (const schema of schemas) {
    const byIdentity = new Map<string, ListedSchemaMessage>();
    for (const found of getSchemaMessages(schema)) {
      const { field, code, entry, mutation, environment, message } = found;
      const params = [...(SCHEMA_ISSUE_PARAMS[code] || []), ...(found.params || [])];
      const identity = JSON.stringify([field, code, entry, mutation, message, params]);
      const same = byIdentity.get(identity);
      if (same) {
        if (environment !== undefined && same.environments) same.environments.push(environment);
        continue;
      }
      const item: ListedSchemaMessage = {
        schema: schema.key,
        field,
        code,
        ...(entry === undefined ? {} : { entry }),
        ...(mutation === undefined ? {} : { mutation }),
        ...(environment === undefined ? {} : { environments: [environment] }),
        message,
        params,
      };
      byIdentity.set(identity, item);
      listed.push(item);
    }
  }
  return listed;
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
    console.log(CLI_FORMAT_YELLOW, "No messages found.");
    return;
  }

  console.log("");
  console.log(CLI_FORMAT_BOLD, "Messages");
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
    console.log("");
    console.log(
      `    ${item.field || "(the whole value)"}  ${colorize(item.entry ?? item.code, CLI_COLOR_CYAN)}${
        origin.length > 0 ? `  ${origin.join(", ")}` : ""
      }`,
    );
    console.log(`    ${item.message}`);
    console.log(`    Params: ${item.params.map((param) => `{${param}}`).join(" ")}`);
  }
  console.log("");
  console.log(
    CLI_FORMAT_GREEN,
    `Found ${messages.length} ${messages.length === 1 ? "message" : "messages"} in ${
      new Set(messages.map((item) => item.schema)).size
    } ${new Set(messages.map((item) => item.schema)).size === 1 ? "schema" : "schemas"}.`,
  );
}
