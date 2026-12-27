import type { IncomingMessage, ServerResponse } from "node:http";

import type { InstructionsResponse, ProjectEvent } from "@featurevisor/types";
import { isLoopbackHost } from "@featurevisor/catalog";

import { messageOf, refused } from "./errors";
import { executeInstructions, type ExecuteOptions } from "./execute";
import { LiveProject } from "./live";
import { parseRequest } from "./request";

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

/** An answer to something other than a request that ran */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "invalid_request",
  ) {
    super(message);
  }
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

/** The request's JSON, which a body parser that ran before may have read already */
async function readBody(request: IncomingMessage): Promise<unknown> {
  const { body } = request as { body?: unknown };
  if (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body)) return body;
  const chunks: Buffer[] = [];
  if (body === undefined) for await (const chunk of request) chunks.push(Buffer.from(chunk));
  try {
    return parseRequest(body === undefined ? Buffer.concat(chunks).toString("utf8") : `${body}`);
  } catch (error) {
    throw new HttpError(400, `The request is not JSON: ${messageOf(error)}`);
  }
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
    // a page of another site can send text without asking, but JSON only with leave, never given
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) {
      throw new HttpError(415, 'Send the request with "Content-Type: application/json".');
    }
    const input = await readBody(request);
    let project: ReturnType<LiveProject["project"]>;
    try {
      project = live.project();
    } catch (error) {
      throw new HttpError(
        500,
        `Could not load Featurevisor project configuration: ${messageOf(error)}`,
        "invalid_project_configuration",
      );
    }
    const answer = await executeInstructions(project, input, options);
    if (answer.written) live.changed();
    send(response, 200, answer);
  }

  async function handler(request: IncomingMessage, response: ServerResponse) {
    try {
      // a site can point a name of its own at this machine, and would then be let in as itself
      if (!isLoopbackHost(request.headers.host)) {
        throw new HttpError(421, "Instructions answer only on this machine, as localhost.");
      }
      // whatever the server it is mounted in allows other sites
      const { origin } = request.headers;
      if (origin !== undefined && !isLoopbackHost(origin.replace(/^https?:\/\//, ""))) {
        throw new HttpError(403, "Only pages served from this machine may use instructions.");
      }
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
