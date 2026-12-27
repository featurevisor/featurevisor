import type { InstructionsResponse } from "@featurevisor/types";

import type { Plugin } from "../cli";
import type { ExecuteOptions, InstructionsDependencies } from "./execute";

/**
 * Instructions: JSON that reads and changes a project, all or nothing. The command and the Node
 * entry point load their code only when they run, so nothing else starts slower for them.
 */

export type { ExecuteOptions, InstructionsDependencies } from "./execute";

/** Runs a request against a project. Any input is accepted, and problems come back as errors. */
export function executeInstructions(
  deps: InstructionsDependencies,
  request: unknown,
  options?: ExecuteOptions,
): Promise<InstructionsResponse> {
  const { executeInstructions: execute } = require("./execute") as typeof import("./execute");
  return execute(deps, request, options);
}

export const executePlugin: Plugin = {
  command: "execute [request]",
  description: "Read and change definitions with JSON instructions, all or nothing",
  handler: async function (options) {
    const { runExecute } = require("./run") as typeof import("./run");
    return runExecute(options);
  },
  examples: [
    {
      command: "execute changes.json",
      description: "Run the instructions in a file, and write every change or none",
    },
    {
      command: "execute changes.json --dry-run",
      description: "Show every file the instructions would change, without writing",
    },
    {
      command: `execute '{"op":"read","feature":"checkout"}'`,
      description: "Run an instruction given as JSON",
    },
    {
      command: "execute --json < changes.json",
      description: "Read the request from standard input and print the JSON response",
    },
  ],
};
