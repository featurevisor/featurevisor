import type { IncomingMessage, ServerResponse } from "node:http";

import type { InstructionsResponse, ProjectEvent } from "@featurevisor/types";

import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { messageOf, refused } from "./errors";
import { executeWith, type ExecuteOptions } from "./execute";
import { LiveProject } from "./live";

/**
 * Instructions over HTTP, for any Node server to mount at a path of its choice: POST runs a request,
 * GET streams what changes. It answers from one path, whose name it never needs to know, since
 * some servers take the part it is mounted at out of the URL and others leave it in.
 */

export interface InstructionsHandlerOptions extends ExecuteOptions {
  rootDirectoryPath: string;
}

export interface InstructionsHandler {
  (request: IncomingMessage, response: ServerResponse): Promise<void>;
  /** Settles once the project has been read and checked, so requests are fast. They work before it too. */
  ready: Promise<void>;
  /** Stops watching the project and ends every stream, so the server and the process can end */
  close(): Promise<void>;
}

function send(response: ServerResponse, status: number, body: InstructionsResponse): void {
  let text: string;
  try {
    text = JSON.stringify(body);
  } catch {
    // more than one string can hold, as when every definition of a huge project is read at once
    const problem = refused("The answer is too long to send. Ask for less in one request.");
    return send(response, 500, { ...problem, written: body.written });
  }
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(text);
}

/**
 * A handler of instructions for the project in a directory. It reads the project at once, and keeps
 * it ready from then on, by watching its files, until it is closed.
 */
export function createInstructionsHandler({
  rootDirectoryPath,
  ...options
}: InstructionsHandlerOptions): InstructionsHandler {
  const streams = new Set<ServerResponse>();
  let closed = false;
  const tell = (stream: ServerResponse, event: ProjectEvent) =>
    stream.write(`data: ${JSON.stringify(event)}\n\n`);
  const live = new LiveProject(rootDirectoryPath, options.set, (event) =>
    streams.forEach((stream) => tell(stream, event)),
  );

  async function listen(response: ServerResponse) {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      // a compressing server would hold events back
      "Cache-Control": "no-cache, no-transform",
      // or a client would ask a server that is stopping for another stream, again and again
      Connection: "close",
    });
    response.flushHeaders();
    response.on("close", () => streams.delete(response));
    await live.ready;
    if (response.destroyed) return;
    live.current().forEach((event) => tell(response, event));
    if (closed) response.end();
    else streams.add(response);
  }

  async function execute(request: IncomingMessage, response: ServerResponse) {
    const input = await readJson(request);
    let broken: HttpError | undefined;
    const load = () => {
      try {
        return live.project();
      } catch (error) {
        broken = new HttpError(
          500,
          `Could not load Featurevisor project configuration: ${messageOf(error)}`,
          "invalid_project_configuration",
        );
        throw broken;
      }
    };
    const answer = await executeWith(rootDirectoryPath, load, input, options);
    if (broken) throw broken;
    if (answer.written) live.changed();
    send(response, 200, answer);
  }

  async function handler(request: IncomingMessage, response: ServerResponse) {
    try {
      refuseOthers(request);
      if (request.method === "GET") return await listen(response);
      if (request.method === "POST") return await execute(request, response);
      response.setHeader("Allow", "GET, POST");
      throw new HttpError(405, "POST a request, or GET a stream of what changes.");
    } catch (error) {
      // a stream that has begun can only end
      if (response.headersSent) return void response.end();
      const { status, code } =
        error instanceof HttpError ? error : { status: 500, code: "internal_error" };
      send(response, status, refused(messageOf(error), code));
    }
  }

  return Object.assign(handler, {
    ready: live.ready,
    async close() {
      closed = true;
      streams.forEach((stream) => stream.end());
      streams.clear();
      await live.close();
    },
  });
}
