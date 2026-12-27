import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import * as http from "node:http";

import { execute } from "../editorial/client";
import { PROJECT_HEADER } from "../served";
import { createCatalogPlugin, createEditorPlugin, serveCatalog, type CatalogRuntime } from ".";
import { startCatalogServer } from "./server";

describe("a Catalog that edits", () => {
  let root: string;
  let output: string;
  let close: () => Promise<void> = async () => undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-editorial-"));
    output = path.join(root, "catalog");
    fs.mkdirSync(path.join(output, "data"), { recursive: true });
    fs.writeFileSync(path.join(output, "data", "manifest.json"), "{}");
    fs.writeFileSync(path.join(output, "index.html"), "<html><head></head><body></body></html>");
    fs.mkdirSync(path.join(root, "dist", "editorial"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist", "editorial", "index.js"), "export {};");
    // Stands in for Core's, and says which project it was made for
    fs.writeFileSync(
      path.join(root, "handler.js"),
      `exports.createInstructionsHandler = ({ rootDirectoryPath }) => Object.assign(
        async (request, response) => response.end(request.method + " " + rootDirectoryPath),
        { close: async () => require("fs").writeFileSync(${JSON.stringify(path.join(root, "closed"))}, "") },
      );
      exports.createRepositoryHandler = ({ rootDirectoryPath }) => Object.assign(
        async (request, response) => response.end("repository of " + rootDirectoryPath),
        { close: async () => {} },
      );`,
    );
  });

  afterEach(async () => {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** Serves the project, and answers what is asked of it */
  async function serve(editorial: boolean, basePath = "/") {
    const created = jest.spyOn(http.Server.prototype, "listen");
    const handle = await startCatalogServer(
      {
        outputDirectoryPath: output,
        port: 0,
        basePath,
        editorial: editorial
          ? {
              rootDirectoryPath: root,
              instructionsHandlerPath: path.join(root, "handler.js"),
              repositoryHandlerPath: path.join(root, "handler.js"),
              assetsDirectoryPath: path.join(root, "dist"),
            }
          : undefined,
      },
      (error) => {
        throw error;
      },
    );
    const server = created.mock.contexts[0] as http.Server;
    created.mockRestore();
    close = handle.close;
    const { port } = server.address() as AddressInfo;
    return async (address: string, method = "GET", headers?: Record<string, string>) => {
      const response = await fetch(`http://127.0.0.1:${port}${address}`, { method, headers });
      return { status: response.status, body: await response.text() };
    };
  }

  const getMark = (html: string) =>
    /<meta name="featurevisor-catalog-editorial" content="([^"]+)">/.exec(html)?.[1];

  test("marks its pages, runs instructions, and has the code that edits", async () => {
    const ask = await serve(true);
    for (const page of ["/", "/features/checkout"]) {
      expect(getMark((await ask(page)).body)).toMatch(/^[0-9a-f]{12}$/);
    }
    expect(await ask("/instructions", "POST")).toEqual({ status: 200, body: `POST ${root}` });
    expect((await ask("/repository")).body).toBe(`repository of ${root}`);

    expect(await ask("/editorial/index.js")).toEqual({ status: 200, body: "export {};" });
    expect((await ask("/editorial/nothing.js")).status).toBe(404);
    expect((await ask("/editorial/..%2f..%2fhandler.js")).status).toBe(404);

    await close();
    close = async () => undefined;
    expect(fs.existsSync(path.join(root, "closed"))).toBe(true);
  });

  test("does nothing for a page of another project", async () => {
    const ask = await serve(true);
    const own = getMark((await ask("/")).body)!;
    for (const address of ["/instructions", "/repository"]) {
      expect((await ask(address, "POST", { [PROJECT_HEADER]: own })).body).toContain(root);
      const { status, body } = await ask(address, "POST", { [PROJECT_HEADER]: "another" });
      expect(status).toBe(409);
      const { message } = JSON.parse(body).error;
      expect(message).toMatch(/^Another project is open here/);
      expect(JSON.parse(body).errors).toMatchObject([{ message }]);
      if (address === "/repository") continue;
      // and the page has it in these words, as it says there what to do
      const answer = jest
        .spyOn(globalThis, "fetch")
        .mockResolvedValue({ json: async () => JSON.parse(body) } as Response);
      await expect(execute({ instructions: [] })).rejects.toThrow(message);
      answer.mockRestore();
    }
  });

  test("does so under a path of its own", async () => {
    const ask = await serve(true, "/internal/catalog/");
    expect((await ask("/internal/catalog/instructions", "POST")).body).toBe(`POST ${root}`);
    expect((await ask("/instructions", "POST")).status).toBe(404);
  });

  test("leaves nothing of it in the files it serves", async () => {
    const ask = await serve(true);
    await ask("/");
    expect(getMark(fs.readFileSync(path.join(output, "index.html"), "utf8"))).toBeUndefined();
  });

  test("is only for reading without the option", async () => {
    const ask = await serve(false);
    expect(getMark((await ask("/")).body)).toBeUndefined();
    for (const address of ["/instructions", "/repository", "/editorial/index.js"]) {
      expect(await ask(address)).toEqual({ status: 404, body: "404 Not Found" });
    }
    // Whatever it is asked for, there is nothing that it changes
    for (const address of ["/", "/instructions", "/repository", "/features/checkout"]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect((await ask(address, method)).status).toBe(405);
      }
    }
    expect((await ask("/features/checkout", "HEAD")).status).toBe(200);
  });

  test("is refused by what cannot run instructions", async () => {
    await expect(
      serveCatalog(
        {} as CatalogRuntime,
        root,
        { catalogDirectoryPath: output },
        {},
        { port: 0, editorial: true },
      ),
    ).rejects.toThrow("has no editor");
  });

  test.each([
    ["editor", createEditorPlugin, true],
    ["catalog", createCatalogPlugin, false],
  ])("has %s say whether its pages can edit", async (command, createPlugin, editorial) => {
    const stop = new Error("Far enough");
    const api = { serveCatalog: jest.fn().mockRejectedValue(stop) };
    const plugin = createPlugin({} as CatalogRuntime, api as never);
    expect(plugin.command.split(" ")[0]).toBe(command);
    const run = plugin.handler({
      rootDirectoryPath: root,
      projectConfig: { catalogDirectoryPath: output },
      datasource: {},
      parsed: { _: [command], assets: false },
    });
    await expect(run).rejects.toBe(stop);
    expect(api.serveCatalog.mock.calls[0][3]).toMatchObject({ editorial });
  });
});
