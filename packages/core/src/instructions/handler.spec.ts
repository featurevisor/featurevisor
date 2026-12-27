import * as fs from "fs";
import * as http from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as path from "path";

import type { InstructionResult, InstructionsResponse, ProjectEvent } from "@featurevisor/types";
import { watchCatalogInputs } from "@featurevisor/catalog";

import { lintProject } from "../linter/lintProject";
import {
  createInstructionsHandler,
  type InstructionsHandler,
  type InstructionsHandlerOptions,
} from "./handler";
import { LiveProject } from "./live";
import { withLock } from "./write";

jest.mock("../linter/lintProject", () => {
  const actual = jest.requireActual("../linter/lintProject");
  return { __esModule: true, ...actual, lintProject: jest.fn(actual.lintProject) };
});

// Jest keeps the text of every module, whatever is deleted from the cache of Node
jest.mock("../config/reload", () => {
  const actual = jest.requireActual("../config/reload");
  const reloadProjectConfig = (root: string) => {
    const module = { exports: {} };
    const text = jest.requireActual("fs").readFileSync(`${root}/featurevisor.config.js`, "utf8");
    new Function("module", text)(module);
    return { ...actual.reloadProjectConfig(root), ...module.exports };
  };
  return { ...actual, reloadProjectConfig };
});

jest.mock("@featurevisor/catalog", () => {
  const actual = jest.requireActual("@featurevisor/catalog");
  return { ...actual, watchCatalogInputs: jest.fn(actual.watchCatalogInputs) };
});

// longer than `until` waits, so a test that fails has ended before the next begins
jest.setTimeout(30_000);

const JSON_TYPE = { "Content-Type": "application/json" };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for something to become true, as slowly as a busy machine makes it */
async function until(isTrue: () => boolean) {
  for (const end = Date.now() + 10_000; !isTrue(); await sleep(10)) {
    if (Date.now() > end) throw new Error("It never happened");
  }
}

describe("instructions over HTTP", () => {
  let root: string;
  const closing: (() => unknown)[] = [];
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-handler-"));
    write("featurevisor.config.js", "module.exports = { tags: ['all'] };\n");
    write("attributes/country.yml", "description: Country\ntype: string\n");
    write("attributes/userId.yml", "description: User ID\ntype: string\n");
  });
  afterEach(async () => {
    for (const close of closing.splice(0).reverse()) await close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** A server that answers with a handler, mounted the way `mount` has it */
  async function serve(
    options: Partial<InstructionsHandlerOptions> = {},
    mount: (handler: InstructionsHandler) => http.RequestListener = (handler) => handler,
  ) {
    const handler = createInstructionsHandler({ rootDirectoryPath: root, ...options });
    const server = http.createServer(mount(handler));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closing.push(() => new Promise((resolve) => server.close(resolve)));
    closing.push(() => handler.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/instructions`;
    const post = async (body: unknown, headers: Record<string, string> = JSON_TYPE) => {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      const response = await fetch(url, { method: "POST", headers, body: text });
      return { status: response.status, body: (await response.json()) as InstructionsResponse };
    };
    /** Everything the stream has told so far */
    const listen = async () => {
      const events: ProjectEvent[] = [];
      const response = await new Promise<http.IncomingMessage>((resolve, reject) =>
        http.get(url, resolve).on("error", reject),
      );
      let text = "";
      response.on("data", (chunk) => {
        const parts = (text += chunk).split("\n\n");
        text = parts.pop()!;
        events.push(...parts.map((part) => JSON.parse(part.replace(/^data: /, ""))));
      });
      closing.push(() => response.destroy());
      return { events, response };
    };
    return { handler, url, post, listen };
  }

  const describeAs = (description: string) => ({
    op: "update",
    attribute: "country",
    patch: [{ op: "replace", path: "/description", value: description }],
  });

  it("answers a request as Node and the CLI do, whether or not it succeeds", async () => {
    const { post } = await serve();
    const answer = await post({ op: "read", attribute: "country" });
    expect(answer).toMatchObject({
      status: 200,
      body: { ok: true, results: [{ attribute: "country", file: "attributes/country.yml" }] },
    });
    expect(await post({ op: "read", attribute: "contry" })).toMatchObject({
      status: 200,
      body: { ok: false, errors: [{ code: "not_found" }] },
    });
    expect((await post(describeAs("Where"))).body.written).toBe(true);
    expect(read("attributes/country.yml")).toBe("description: Where\ntype: string\n");
  });

  it("says what is wrong with anything that is no request, in the shape of a response", async () => {
    const { post, url } = await serve();
    const wrong = async (response: Promise<{ status: number; body: InstructionsResponse }>) => {
      const { status, body } = await response;
      expect(body).toMatchObject({ version: 1, ok: false, written: false, results: [] });
      return [status, body.errors[0].message];
    };
    expect(await wrong(post("{"))).toEqual([400, expect.stringContaining("not JSON")]);
    expect(await wrong(post(""))).toEqual([400, expect.stringContaining("not JSON")]);
    expect(await wrong(post({ op: "read", attribute: "country" }, {}))).toEqual([
      415,
      expect.stringContaining("application/json"),
    ]);
    const response = await fetch(url, { method: "PUT", headers: JSON_TYPE, body: "{}" });
    expect([response.status, response.headers.get("allow")]).toEqual([405, "GET, POST"]);
  });

  it("says so when an answer is too long to send, and goes on", async () => {
    const { post } = await serve();
    const { stringify } = JSON;
    const long = jest.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest) => {
      if ((value as InstructionsResponse)?.results?.length) throw new RangeError("Invalid string");
      return stringify(value, ...(rest as []));
    }) as typeof JSON.stringify);
    const answer = await post(describeAs("Where")).finally(() => long.mockRestore());
    expect(answer).toMatchObject({
      status: 500,
      body: {
        ok: false,
        written: true,
        errors: [{ message: expect.stringContaining("too long") }],
      },
    });
    expect((await post({ op: "read", attribute: "country" })).status).toBe(200);
  });

  it("lets no other site in, by any name or without asking", async () => {
    const { url, post } = await serve();
    // a page can send a form or text to another site without its leave
    const form = { "Content-Type": "application/x-www-form-urlencoded" };
    for (const headers of [form, { "Content-Type": "text/plain" }]) {
      expect((await post([describeAs("Theirs")], headers)).status).toBe(415);
    }
    // and must ask for leave to send JSON, which is not given
    const asked = await fetch(url, { method: "OPTIONS", headers: { Origin: "https://a.example" } });
    expect(asked.status).toBe(403);
    expect(asked.headers.get("access-control-allow-origin")).toBeNull();
    // even where the server it is mounted in gives every site leave
    for (const Origin of ["https://a.example", "http://localhost.a.example", "null"]) {
      const { status, body } = await post(describeAs("Theirs"), { ...JSON_TYPE, Origin });
      expect([status, body.ok]).toEqual([403, false]);
      expect((await fetch(url, { headers: { Origin } })).status).toBe(403);
    }
    for (const Origin of ["http://localhost:3000", "https://127.0.0.1", "http://[::1]:80"]) {
      expect((await post({ op: "describe" }, { ...JSON_TYPE, Origin })).status).toBe(200);
    }
    // a name of its own that leads to this machine makes it the same site, but for the name
    const status = await new Promise((resolve) => {
      const headers = { ...JSON_TYPE, Host: "rebound.example" };
      const request = http.request(url, { method: "POST", headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.end(JSON.stringify(describeAs("Theirs")));
    });
    expect(status).toBe(421);
    expect(read("attributes/country.yml")).toContain("description: Country");
  });

  it("mounts in servers that shorten the URL and read the body before it", async () => {
    const parsed = await serve({}, (handler) => async (request, response) => {
      // as Express does with express.json() and app.use("/instructions", handler)
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      Object.assign(request, { url: "/", body: JSON.parse(Buffer.concat(chunks).toString()) });
      await handler(request, response);
    });
    expect((await parsed.post({ op: "describe" })).body.ok).toBe(true);
    const raw = await serve({}, (handler) => async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      await handler(Object.assign(request, { body: Buffer.concat(chunks) }), response);
    });
    expect((await raw.post({ op: "describe" })).body.ok).toBe(true);
  });

  it("only previews, and works in one Set, when it was made to", async () => {
    const { post } = await serve({ dryRun: true });
    const { body } = await post(describeAs("Where"));
    expect(body).toMatchObject({ ok: true, dryRun: true, written: false });
    expect(body.changes).toHaveLength(1);
    expect(read("attributes/country.yml")).toContain("description: Country");
  });

  it("tells what changed, whoever changed it, and what the project holds to start with", async () => {
    const { handler, post, listen } = await serve();
    const { events } = await listen();
    await until(() => events.length === 1);
    const described = (await post({ op: "describe" })).body.results[0];
    expect(events).toEqual([
      { hash: (described as InstructionResult<"describe">).hash, changes: [] },
    ]);

    const saved = (await post(describeAs("Where"))).body.changes[0];
    await until(() => events.length === 2);
    expect(events[1].changes).toEqual([
      { attribute: "country", change: "update", hash: saved.hash },
    ]);

    write("attributes/plan.yml", "description: Plan\ntype: string\n");
    fs.rmSync(path.join(root, "attributes/userId.yml"));
    await until(() => events.length === 3);
    expect(events[2].changes).toEqual([
      { attribute: "plan", change: "create", hash: expect.any(String) },
      { attribute: "userId", change: "delete" },
    ]);

    // closing ends the stream, and requests are still answered
    const ended = await listen();
    const end = new Promise((resolve) => ended.response.on("end", resolve));
    await until(() => ended.events.length === 1);
    await handler.close();
    await end;
    expect((await post({ op: "describe" })).body.ok).toBe(true);
  });

  it("checks what it wrote no second time, and settles after every change", async () => {
    const refresh = jest.spyOn(LiveProject.prototype as never as { refresh(): void }, "refresh");
    const lints = lintProject as jest.Mock;
    const { handler, post, listen } = await serve();
    await handler.ready;
    const { events } = await listen();
    await until(() => events.length === 1);
    refresh.mockClear();
    lints.mockClear();

    await post(describeAs("Where"));
    await until(() => events.length === 2);
    await sleep(500);
    expect(events).toHaveLength(2);
    expect(lints).toHaveBeenCalledTimes(1); // for the write itself
    // the write and the events of its files make one reading, or a second when they come late
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(2);

    // the same file saved again with what it held is no change
    write("attributes/country.yml", read("attributes/country.yml"));
    await sleep(500);
    expect(events).toHaveLength(2);
    expect(lints).toHaveBeenCalledTimes(1);

    // one edited by hand has been checked by the time anyone hears of it
    write("attributes/country.yml", "description: By hand\ntype: string\n");
    await until(() => events.length === 3);
    expect(lints).toHaveBeenCalledTimes(2);
    expect((await post({ op: "lint" })).body.results).toMatchObject([{ valid: true }]);
    expect(lints).toHaveBeenCalledTimes(2);
    refresh.mockRestore();
  });

  it("tells of its own writes where watching files brings no events", async () => {
    const quiet = () => () => {};
    // watched again once the configuration changes
    (watchCatalogInputs as jest.Mock).mockImplementationOnce(quiet).mockImplementationOnce(quiet);
    const { post, listen } = await serve();
    const { events } = await listen();
    await until(() => events.length === 1);
    expect(events[0].changes).toEqual([]);
    await post(describeAs("Where"));
    await until(() => events.length === 2);
    expect(events[1].changes).toMatchObject([{ attribute: "country", change: "update" }]);
    // a request notices the configuration too
    write("featurevisor.config.js", "module.exports = { tags: ['all', 'web'] };\n");
    const { body } = await post({ op: "describe" });
    await until(() => events.length === 3);
    const { hash } = body.results[0] as InstructionResult<"describe">;
    expect(events[2]).toEqual({ hash, config: true, changes: [] });
  });

  it("sees an edit in the request right after it, before any event of it", async () => {
    const { handler, post } = await serve();
    await handler.ready;
    for (const description of ["One", "Two", "Three"]) {
      write("attributes/country.yml", `description: ${description}\ntype: string\n`);
      const { body } = await post({ op: "read", attribute: "country", path: "/description" });
      expect(body.results).toMatchObject([{ value: description }]);
    }
  });

  it("checks a change against the project as it is once it is its turn", async () => {
    let arrived = 0;
    const { handler, post } = await serve({}, (handle) => (request, response) => {
      arrived++;
      void handle(request, response);
    });
    await handler.ready;
    const value = { description: "Paying", tags: ["all"], bucketBy: "userId", rules: [] };
    const create = (feature: string) => post({ op: "create", feature, value });
    const allow = (tag: string) =>
      write("featurevisor.config.js", `module.exports = { tags: ['${tag}'] };\n`);

    // it waits for another one, and somebody edits the configuration meanwhile
    const waiting = withLock(root, async () => {
      const answer = create("checkout");
      await until(() => arrived === 1);
      await sleep(50);
      allow("other");
      return { answer };
    });
    const { body } = await (await waiting).answer;
    expect(body).toMatchObject({ ok: false, written: false });
    expect(body.errors[0].message).toMatch(/^Unknown tag "all"/);

    // or while it is checked
    allow("all");
    expect((await post({ op: "lint" })).body.results).toMatchObject([{ valid: true }]);
    const lint = jest.mocked(lintProject);
    const actual = lint.getMockImplementation()!;
    lint.mockImplementationOnce((...args) => {
      allow("other");
      return actual(...args);
    });
    expect((await create("checkout")).body).toMatchObject({
      written: false,
      errors: [{ code: "conflict", message: expect.stringMatching(/^The project's config/) }],
    });
    write("featurevisor.config.js", "module.exports = {");
    expect(await create("checkout")).toMatchObject({
      status: 500,
      body: { errors: [{ code: "invalid_project_configuration" }] },
    });
    expect(fs.existsSync(path.join(root, "features"))).toBe(false);
  });

  it("keeps every Set ready, and tells which one changed", async () => {
    write("featurevisor.config.js", "module.exports = { sets: true, tags: ['all'] };\n");
    for (const set of ["dev", "production"]) {
      write(`sets/${set}/attributes/country.yml`, "description: Country\ntype: string\n");
    }
    const all = await serve();
    const one = await serve({ set: "dev" });
    const [everything, dev] = [(await all.listen()).events, (await one.listen()).events];
    await until(() => everything.length === 2 && dev.length === 1);
    expect(everything.map(({ set }) => set)).toEqual(["dev", "production"]);
    expect(dev.map(({ set }) => set)).toEqual(["dev"]);

    const set = "production";
    expect((await one.post({ op: "describe" })).body.results).toMatchObject([{ set: "dev" }]);
    expect((await one.post({ set, instructions: [{ op: "lint" }] })).body.errors).toMatchObject([
      { code: "invalid_set" },
    ]);
    expect((await all.post({ set, instructions: [describeAs("Where")] })).body.written).toBe(true);
    await until(() => everything.length === 3);
    expect(everything[2]).toMatchObject({ set, changes: [{ attribute: "country" }] });

    fs.rmSync(path.join(root, "sets/production"), { recursive: true });
    await until(() => everything.length === 4);
    expect(everything[3]).toMatchObject({ set, changes: [{ change: "delete" }] });
    write("sets/qa/attributes/country.yml", "description: Country\ntype: string\n");
    await until(() => everything.length === 5);
    expect(everything[4]).toMatchObject({
      set: "qa",
      changes: [{ attribute: "country", change: "create" }],
    });
    expect(dev).toHaveLength(1);
  });

  it("ends the streams that are still to begin when it is closed", async () => {
    const { handler, url } = await serve();
    const [early] = await Promise.all([fetch(url), handler.close()]);
    const late = await fetch(url);
    // the connection goes with it, or the client would ask for another over it
    expect(late.headers.get("connection")).toBe("close");
    // neither text would be whole while its stream is open
    for (const stream of [early, late]) expect(await stream.text()).toMatch(/^data: /);
  });
});
