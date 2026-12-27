import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { PluginHandlerOptions } from "../cli";
import { FeaturevisorCLIError } from "../error";
import { getProjectSetExecutions } from "../sets";
import { refused } from "./errors";
import { createInstructionsHandler } from "./handler";

const PATH = "/instructions";
const DEFAULT_PORT = 4000;

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        new FeaturevisorCLIError(
          error.code === "EADDRINUSE"
            ? `Port ${port} is in use. Choose another with --port.`
            : `Could not listen on port ${port}: ${error.message}`,
          { code: "port_unavailable" },
        ),
      ),
    );
    server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

/** How long requests that run or arrive when the server is stopped have to end */
const LAST_REQUESTS_MS = 2000;

/** Resolves when the process is asked to stop. Asked again, it stops at once. */
function stopped(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop).off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop).on("SIGTERM", stop);
  });
}

/** `featurevisor execute --serve`: answers instructions over HTTP on this machine until it is stopped */
export async function serveInstructions({
  rootDirectoryPath,
  projectConfig,
  datasource,
  parsed,
}: PluginHandlerOptions): Promise<number> {
  const { port = DEFAULT_PORT, dryRun, set, request } = parsed;
  if (request !== undefined) {
    throw new FeaturevisorCLIError("A server is sent its requests, so give --serve none.", {
      code: "invalid_cli_arguments",
    });
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new FeaturevisorCLIError("--port takes a number from 0 to 65535.", {
      code: "invalid_cli_arguments",
    });
  }
  // refuses a Set the project does not have
  if (set !== undefined) await getProjectSetExecutions(projectConfig, datasource, set);

  const server = http.createServer((request, response) => {
    if (request.url?.split("?")[0] === PATH) return void instructions(request, response);
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify(refused(`Instructions are at ${PATH}.`)));
  });
  // before the project is read, so a port that is taken is known at once
  const listening = await listen(server, port);
  const stopping = stopped();
  const started = performance.now();
  const instructions = createInstructionsHandler({
    rootDirectoryPath,
    ...(dryRun === true ? { dryRun } : {}),
    ...(set !== undefined ? { set } : {}),
  });
  console.log(`Instructions are served at http://127.0.0.1:${listening}${PATH}`);
  console.log("POST runs a request, GET streams what changes. Stop with Ctrl+C.");
  void instructions.ready.then(() =>
    console.log(`Ready after ${Math.round(performance.now() - started)} ms`),
  );

  await stopping;
  const ended = new Promise((resolve) => server.close(resolve));
  setTimeout(() => server.closeAllConnections(), LAST_REQUESTS_MS).unref();
  await instructions.close();
  await ended;
  return 0;
}
