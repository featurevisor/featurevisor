import { createHash } from "crypto";
import * as fs from "fs";
import http from "http";
import * as path from "path";
import { Worker } from "worker_threads";

import { EDITORIAL_MARK, PROJECT_HEADER } from "../served";

export interface CatalogServerSettings {
  outputDirectoryPath: string;
  port: number;
  basePath: string;
  liveReload?: boolean;
  /** Hold requests for the manifest until `show` says which one, rather than read the last one */
  waiting?: boolean;
  /** Serve pages that can change the project */
  editorial?: CatalogEditorialSettings;
}

/**
 * What editing needs from the server. None of it is ever in the output directory, so a Catalog
 * that is exported cannot edit. Plain values only, as they are handed to a thread.
 */
export interface CatalogEditorialSettings {
  rootDirectoryPath: string;
  /** The module that has `createInstructionsHandler`, which the Catalog cannot import itself */
  instructionsHandlerPath: string;
  /** The same for `createRepositoryHandler` */
  repositoryHandlerPath: string;
  /** Where the package keeps the code of the editing pages */
  assetsDirectoryPath: string;
}

/** What Core's handlers are, as far as a server needs to know */
type Handler = ((request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>) & {
  close: () => Promise<void>;
};

/** What only an editor answers, which are no pages anywhere else */
const EDITOR_ADDRESSES = ["/instructions", "/repository"];

/** Where the editing code is, in the package and in the address alike */
export const EDITORIAL_DIRECTORY = "editorial";

/** A Catalog kept in memory, for the time until the output directory has a newer one */
export interface CatalogShown {
  /** The manifest as JSON */
  manifest: string;
  /** Blocks it names that are not in the output directory, by path, as JSON */
  blocks?: Map<string, string>;
}

export interface CatalogServerHandle {
  close: () => Promise<void>;
  setOutputDirectoryPath: (outputDirectoryPath: string) => void;
  setBasePath: (basePath: string) => void;
  /** Serve this instead of the output directory's manifest, or that one again without it */
  show: (shown?: CatalogShown) => void;
  /** Tell open pages that there is something newer */
  triggerReload: () => void;
}

const IMMUTABLE = "public, max-age=31536000, immutable";

function getContentType(filePath: string) {
  const extension = path.extname(filePath);

  switch (extension) {
    case ".js":
      return "text/javascript";
    case ".css":
      return "text/css";
    case ".json":
      return "application/json";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    case ".ico":
      return "image/x-icon";
    default:
      return "text/html";
  }
}

/**
 * Follows the server from the page. The app takes a newer Catalog in place, and says so by
 * cancelling the event. A Catalog that moved, or a page without the app, loads again, but not one
 * still loading, which has read nothing yet.
 */
function getCatalogLiveReloadClientScript() {
  return `<script>
(() => {
  const base = document.querySelector('meta[name="featurevisor-catalog-base"]');
  const oldBase = base ? base.getAttribute("content") : "/";
  let source;
  const tell = (name) =>
    window.dispatchEvent(new CustomEvent("featurevisor-catalog:" + name, { cancelable: true }));
  const listen = () => {
    source = new EventSource(oldBase + "__featurevisor_catalog_reload");
    source.onopen = () => tell("connect");
    source.addEventListener("reload", (event) => {
      const nextBase = event.data;
      const { pathname, search, hash } = window.location;
      if (/^\\/(?:[A-Za-z0-9_-]+\\/)*$/.test(nextBase) && nextBase !== oldBase) {
        window.location.assign(nextBase + pathname.slice(oldBase.length) + search + hash);
      } else if (tell("refresh") && document.readyState === "complete") {
        window.location.reload();
      }
    });
    source.onerror = () => {
      source.close();
      tell("disconnect");
      // What is on screen stays until the server is back
      const wait = () =>
        setTimeout(() => fetch(oldBase, { cache: "no-store" }).then(() => window.location.reload(), wait), 1000);
      wait();
    };
  };
  listen();
  // A page that was left is kept for going back to it, along with its connection, and a browser
  // has only a few of those for one server
  window.addEventListener("pagehide", () => source.close());
  window.addEventListener("pageshow", (event) => event.persisted && listen());
})();
</script>`;
}

function injectCatalogLiveReloadClient(html: string) {
  const script = getCatalogLiveReloadClientScript();

  if (html.includes("</body>")) {
    return html.replace("</body>", `${script}</body>`);
  }

  return `${html}${script}`;
}

const identifyProject = ({ rootDirectoryPath }: CatalogEditorialSettings) =>
  createHash("sha256").update(rootDirectoryPath).digest("hex").slice(0, 12);

/**
 * Tells the page that it can edit, and which project, since another one may have been served from
 * the same address and left unsaved changes in the browser.
 */
function markEditorial(html: string, editorial: CatalogEditorialSettings) {
  const mark = `<meta name="${EDITORIAL_MARK}" content="${identifyProject(editorial)}">`;
  return html
    .replace(/<head\b[^>]*>/i, (head) => head + mark)
    .replace("<title>Featurevisor Catalog<", "<title>Featurevisor Editor<");
}

/** Said to a page that was left open from another project, in the form of either handler */
const OTHER_PROJECT = {
  code: "conflict",
  message: "Another project is open here by now, so nothing was done. Load the page again.",
};

export function isPathWithinDirectory(directoryPath: string, candidatePath: string) {
  const relativePath = path.relative(directoryPath, candidatePath);
  return (
    relativePath === "" ||
    (!path.isAbsolute(relativePath) &&
      relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`))
  );
}

async function resolveWithinRealDirectory(directoryPath: string, candidatePath: string) {
  let realDirectoryPath: string;

  try {
    realDirectoryPath = await fs.promises.realpath(directoryPath);
  } catch {
    return undefined;
  }

  let existingPath = candidatePath;
  const missingPathSegments: string[] = [];
  while (true) {
    try {
      const realExistingPath = await fs.promises.realpath(existingPath);
      const resolvedCandidatePath = path.resolve(
        realExistingPath,
        ...missingPathSegments.reverse(),
      );
      return isPathWithinDirectory(realDirectoryPath, resolvedCandidatePath)
        ? resolvedCandidatePath
        : undefined;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return undefined;
      }

      const parentPath = path.dirname(existingPath);
      if (parentPath === existingPath) {
        return undefined;
      }
      missingPathSegments.push(path.basename(existingPath));
      existingPath = parentPath;
    }
  }
}

/** Host names that resolve to this machine, with or without a port. */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = (host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0])
    .toLowerCase()
    .replace(/\.$/, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(name)
  );
}

export async function resolveCatalogRequestPath(outputDirectoryPath: string, requestUrl: string) {
  let requestedUrl: string;

  try {
    requestedUrl = decodeURIComponent(requestUrl.split("?")[0]);
  } catch {
    return { status: "invalid" as const };
  }

  if (requestedUrl.includes("\0")) {
    return { status: "invalid" as const };
  }

  const portableUrl = requestedUrl.replace(/\\/g, "/");
  const requestedPath = portableUrl === "/" ? "/index.html" : portableUrl;
  const assetPath = requestedPath === "/favicon.ico" ? "/favicon.png" : requestedPath;
  const resolvedOutputDirectoryPath = path.resolve(outputDirectoryPath);
  const filePath = path.resolve(resolvedOutputDirectoryPath, assetPath.replace(/^\/+/, ""));
  const resolvedFilePath = isPathWithinDirectory(resolvedOutputDirectoryPath, filePath)
    ? await resolveWithinRealDirectory(resolvedOutputDirectoryPath, filePath)
    : undefined;

  if (!resolvedFilePath) {
    return { status: "unsafe" as const };
  }

  return { status: "ok" as const, requestedPath, filePath: resolvedFilePath };
}

/** Serves the output directory on this machine alone, in the thread that calls it */
export async function startCatalogServer(
  settings: CatalogServerSettings,
  onError: (error: Error) => void,
  /** Is told while something is being done that would go on without this process */
  onWorking?: (isWorking: boolean) => void,
): Promise<CatalogServerHandle> {
  const { port, liveReload, editorial } = settings;
  let { outputDirectoryPath, basePath, waiting } = settings;
  let shown: CatalogShown | undefined;
  // Kept once shown, since a page may still be reading them when the next manifest is out
  let blocks: Map<string, string> | undefined;
  let release: Array<() => void> = [];
  const liveReloadClients = new Set<http.ServerResponse>();
  let instructions: Handler | undefined;
  let repository: Handler | undefined;

  /** The page as this server serves it, which the file in the output directory knows nothing of */
  function toPage(html: string) {
    const page = editorial ? markEditorial(html, editorial) : html;
    return liveReload ? injectCatalogLiveReloadClient(page) : page;
  }

  function triggerReload() {
    liveReloadClients.forEach((client) => {
      client.write("event: reload\n");
      client.write(`data: ${basePath}\n\n`);
    });
  }

  const server = http.createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (!isLoopbackHost(request.headers.host)) {
      // The server only listens on loopback. Rejecting other names stops DNS rebinding pages.
      response.writeHead(421, { "Content-Type": "text/plain" });
      response.end("421 Misdirected Request");
      return;
    }
    let requestUrl = request.url || "/";
    if (basePath !== "/") {
      if (requestUrl.split("?")[0] === basePath.slice(0, -1)) {
        const search = requestUrl.includes("?") ? requestUrl.slice(requestUrl.indexOf("?")) : "";
        response.writeHead(308, { Location: basePath + search });
        response.end();
        return;
      }
      if (!requestUrl.startsWith(basePath)) {
        response.writeHead(404);
        response.end("404 Not Found");
        return;
      }
      requestUrl = "/" + requestUrl.slice(basePath.length);
    }
    let requestedUrl: string;

    try {
      requestedUrl = decodeURIComponent(requestUrl.split("?")[0]);
    } catch {
      response.writeHead(400, { "Content-Type": "text/plain" });
      response.end("400 Bad Request");
      return;
    }

    if (liveReload && requestedUrl === "/__featurevisor_catalog_reload") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      response.write("\n");
      liveReloadClients.add(response);
      request.on("close", () => liveReloadClients.delete(response));
      return;
    }

    const project = request.headers[PROJECT_HEADER];
    if (editorial && project && project !== identifyProject(editorial)) {
      request.resume();
      response.writeHead(409, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: false, errors: [OTHER_PROJECT], error: OTHER_PROJECT }));
      return;
    }

    if (instructions && requestedUrl === "/instructions") {
      void instructions(request, response);
      return;
    }

    if (repository && requestedUrl === "/repository") {
      void repository(request, response);
      return;
    }

    // All that is left is for reading, and without an editor that is all there is
    if (request.method !== "GET" && request.method !== "HEAD") {
      request.resume();
      response.writeHead(405, { "Content-Type": "text/plain", Allow: "GET, HEAD" });
      response.end("405 Method Not Allowed");
      return;
    }
    if (EDITOR_ADDRESSES.includes(requestedUrl)) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("404 Not Found");
      return;
    }

    if (requestedUrl === "/data/manifest.json") {
      if (waiting) await new Promise<void>((resolve) => release.push(resolve));
      if (shown) {
        response.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
        });
        response.end(shown.manifest);
        return;
      }
    }
    const block = blocks?.get(requestedUrl.slice(1));
    if (block !== undefined) {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": IMMUTABLE,
      });
      response.end(block);
      return;
    }

    const directoryPath =
      editorial && requestedUrl.startsWith(`/${EDITORIAL_DIRECTORY}/`)
        ? editorial.assetsDirectoryPath
        : outputDirectoryPath;
    const resolution = await resolveCatalogRequestPath(directoryPath, requestUrl);
    if (resolution.status !== "ok") {
      response.writeHead(resolution.status === "invalid" ? 400 : 404, {
        "Content-Type": "text/plain",
      });
      response.end(resolution.status === "invalid" ? "400 Bad Request" : "404 Not Found");
      return;
    }

    const { requestedPath, filePath: safeFilePath } = resolution;
    const cacheControl = /^\/data\/blocks\/[a-f0-9]{64}\.json$/.test(requestedPath)
      ? IMMUTABLE
      : "no-cache";
    response.setHeader("Cache-Control", cacheControl);

    fs.readFile(safeFilePath, (error, content) => {
      if (!error) {
        if (path.basename(safeFilePath) === "index.html") {
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end(toPage(content.toString("utf8")));
          return;
        }

        response.writeHead(200, { "Content-Type": getContentType(safeFilePath) });
        response.end(content);
        return;
      }

      if (
        requestedPath.startsWith("/assets/") ||
        requestedPath.startsWith("/data/") ||
        requestedPath.startsWith(`/${EDITORIAL_DIRECTORY}/`) ||
        requestedPath === "/favicon.ico"
      ) {
        response.setHeader("Cache-Control", "no-cache");
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("404 Not Found");
        return;
      }

      void resolveCatalogRequestPath(outputDirectoryPath, "/index.html").then(
        (indexResolution) => {
          if (indexResolution.status !== "ok") {
            response.writeHead(500, { "Content-Type": "text/plain" });
            response.end("Catalog index.html not found.");
            return;
          }

          fs.readFile(indexResolution.filePath, (indexError, indexContent) => {
            if (indexError) {
              response.writeHead(500, { "Content-Type": "text/plain" });
              response.end("Catalog index.html not found.");
              return;
            }

            response.writeHead(200, { "Content-Type": "text/html" });
            response.end(toPage(indexContent.toString("utf8")));
          });
        },
        () => {
          response.writeHead(500, { "Content-Type": "text/plain" });
          response.end("Catalog index.html not found.");
        },
      );
    });
  });

  server.on("error", onError);

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      server.off("error", failed);
      server.off("listening", ready);
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    server.once("error", failed);
    try {
      server.listen(port, "127.0.0.1", ready);
    } catch (error) {
      failed(error as Error);
    }
  });

  // Not before, as it reads the project, for nothing when the port is taken
  if (editorial) {
    const { rootDirectoryPath } = editorial;
    instructions = require(editorial.instructionsHandlerPath).createInstructionsHandler({
      rootDirectoryPath,
    });
    repository = require(editorial.repositoryHandlerPath).createRepositoryHandler({
      rootDirectoryPath,
      onWorking,
    });
  }

  let closing: Promise<void> | undefined;
  return {
    close: () => {
      if (closing) return closing;
      release.forEach((resolve) => resolve());
      release = [];
      for (const client of liveReloadClients) client.end();
      liveReloadClients.clear();
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
            reject(error);
            return;
          }

          resolve();
        });
        // Closing the Catalog also releases browser preconnections and unfinished requests.
        server.closeAllConnections?.();
      });
      closing = Promise.all([closed, instructions?.close(), repository?.close()]).then(
        () => undefined,
      );
      return closing;
    },
    setOutputDirectoryPath: (nextOutputDirectoryPath: string) => {
      outputDirectoryPath = path.resolve(nextOutputDirectoryPath);
    },
    show: (next) => {
      shown = next;
      if (next?.blocks) blocks = next.blocks;
      waiting = false;
      release.forEach((resolve) => resolve());
      release = [];
    },
    setBasePath: (nextBasePath: string) => {
      basePath = nextBasePath;
    },
    triggerReload,
  };
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** What the thread says to the one that started it */
export type CatalogServerMessage =
  | { type: "listening" }
  | { type: "working"; isWorking: boolean }
  | { type: "error"; message: string; code?: string; listening: boolean };

export type CatalogServerCall = {
  [Method in keyof CatalogServerHandle]: {
    method: Method;
    args: Parameters<CatalogServerHandle[Method]>;
  };
}[keyof CatalogServerHandle];

const THREAD_FILE = path.join(__dirname, "serverThread.js");

/** Whether this is the built package, as a thread runs no TypeScript */
export function canServeFromThread() {
  return fs.existsSync(THREAD_FILE);
}

/**
 * The same server in a thread of its own. Building a Catalog keeps the main one busy for seconds
 * at a time in a large project, and a page should never wait for that.
 */
export async function startCatalogServerThread(
  settings: CatalogServerSettings,
  onError: (error: Error) => void,
): Promise<CatalogServerHandle> {
  const worker = new Worker(THREAD_FILE, { workerData: settings });
  const toError = (message: Extract<CatalogServerMessage, { type: "error" }>) =>
    Object.assign(new Error(message.message), message.code ? { code: message.code } : {});

  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      onError(error);
      void worker.terminate();
      reject(error);
    };
    worker.once("error", fail);
    worker.once("message", (message: CatalogServerMessage) => {
      worker.off("error", fail);
      if (message.type === "error") fail(toError(message));
      else resolve();
    });
  });
  worker.on("error", onError);

  // Only this thread hears of Ctrl+C, and Git would go on without it
  const onSignal = (signal: NodeJS.Signals) => {
    listenForSignals(false);
    void close().finally(() => process.kill(process.pid, signal));
  };
  const listenForSignals = (isWorking: boolean) =>
    STOP_SIGNALS.forEach((signal) => process[isWorking ? "on" : "off"](signal, onSignal));
  worker.on("message", (message: CatalogServerMessage) => {
    if (message.type === "error") onError(toError(message));
    if (message.type === "working") listenForSignals(message.isWorking);
  });

  // From the start, as it may be gone before anyone asks it to close
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));

  const call = (message: CatalogServerCall) => worker.postMessage(message);
  const close = () => {
    call({ method: "close", args: [] });
    return exited;
  };
  return {
    close,
    setOutputDirectoryPath: (...args) => call({ method: "setOutputDirectoryPath", args }),
    setBasePath: (...args) => call({ method: "setBasePath", args }),
    show: (...args) => call({ method: "show", args }),
    triggerReload: () => call({ method: "triggerReload", args: [] }),
  };
}
