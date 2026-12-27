import * as fs from "node:fs";
import * as path from "node:path";

import type { Instruction, InstructionsResponse } from "@featurevisor/types";

import type { PluginHandlerOptions } from "../cli";
import { messageOf } from "./errors";
import { executeInstructions } from "./execute";
import { formatReport } from "./report";
import { asRequest } from "./request";

async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** The request the command was given: a file, "-" for standard input, or the JSON itself */
async function readInput(
  source: string | undefined,
): Promise<{ input: unknown } | { problem: string }> {
  const nothing =
    'Give a request: a JSON file, - for standard input, or the JSON itself, such as \'{"op":"describe"}\'.';
  if (source === undefined && process.stdin.isTTY) return { problem: nothing };
  let text: string;
  try {
    text =
      // yargs gives "-" as an empty string
      source === undefined || source === "-" || source === ""
        ? await readStandardInput()
        : /^\s*[[{]/.test(source)
          ? source
          : fs.readFileSync(path.resolve(source), "utf8");
  } catch (error) {
    return {
      problem: `Could not read the request: ${messageOf(error)}`,
    };
  }
  if (!text.trim()) return { problem: nothing };
  try {
    // PowerShell starts a file it writes with a byte order mark
    return { input: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return {
      problem: `The request is not JSON: ${messageOf(error)}`,
    };
  }
}

function refused(message: string): InstructionsResponse {
  return {
    version: 1,
    ok: false,
    dryRun: false,
    written: false,
    results: [],
    changes: [],
    errors: [{ code: "invalid_request", message }],
    warnings: [],
  };
}

/** `featurevisor execute`: reads a request, runs it, and prints the response or a report of it */
export async function runExecute({
  rootDirectoryPath,
  projectConfig,
  datasource,
  parsed,
}: PluginHandlerOptions): Promise<number> {
  const read = await readInput(parsed.request);
  let response: InstructionsResponse;
  let instructions: Instruction[] = [];

  if ("problem" in read) {
    response = refused(read.problem);
  } else {
    const { input } = read;
    const request = asRequest(input) as { instructions?: unknown } | null;
    instructions = Array.isArray(request?.instructions) ? request.instructions : [];
    // stdout carries only the response, so anything printed on the way goes to stderr
    const log = console.log;
    console.log = (...args: unknown[]) => console.error(...args);
    try {
      response = await executeInstructions(
        { rootDirectoryPath, projectConfig, datasource },
        input,
        {
          ...(parsed.dryRun === true ? { dryRun: true } : {}),
          ...(typeof parsed.set === "string" ? { set: parsed.set } : {}),
        },
      );
    } finally {
      console.log = log;
    }
  }

  if (parsed.json === true || !process.stdout.isTTY) {
    const pretty = parsed.pretty === true || process.stdout.isTTY;
    process.stdout.write(`${JSON.stringify(response, null, pretty ? 2 : undefined)}\n`);
  } else {
    process.stdout.write(`${formatReport(instructions, response)}\n`);
  }
  return response.ok ? 0 : 1;
}
