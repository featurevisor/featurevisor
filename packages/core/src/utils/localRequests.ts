import type { IncomingMessage } from "node:http";

import { isLoopbackHost } from "@featurevisor/catalog";

import { messageOf } from "../instructions/errors";
import { parseRequest } from "../instructions/request";

/** An answer to something other than a request that ran */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "invalid_request",
  ) {
    super(message);
  }
}

/** Refuses whoever is not on this machine, for what can change a project there */
export function refuseOthers({ headers }: IncomingMessage): void {
  // a site can point a name of its own at this machine, and would then be let in as itself
  if (!isLoopbackHost(headers.host)) {
    throw new HttpError(421, "This answers only on its own machine, as localhost.");
  }
  // whatever the server it is mounted in allows other sites
  const { origin } = headers;
  if (origin !== undefined && !isLoopbackHost(origin.replace(/^https?:\/\//, ""))) {
    throw new HttpError(403, "Only pages served from this machine may use this.");
  }
}

/** The request's JSON, which a body parser that ran before may have read already */
export async function readJson(request: IncomingMessage): Promise<unknown> {
  // a page of another site can send text without asking, but JSON only with leave, never given
  if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) {
    throw new HttpError(415, 'Send the request with "Content-Type: application/json".');
  }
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
