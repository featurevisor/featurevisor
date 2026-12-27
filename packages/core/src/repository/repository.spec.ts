import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { createRepositoryHandler } from "./handler";

const ATTRIBUTE = "description: Country\ntype: string\n";
const FEATURE = `description: Checkout
tags: [all]
bucketBy: userId

rules:
  production:
    - key: everyone
      conditions: "*"
      percentage: 5
`;

describe("the repository of a project", () => {
  let directory: string;
  let root: string;
  let server: http.Server;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (file: string, text: string) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const remove = (file: string) => fs.rmSync(path.join(root, file));
  const status = () =>
    git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean);
  const hook = (name: string, lines: string[]) => {
    const file = path.join(root, git("rev-parse", "--git-path", `hooks/${name}`).trim());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  };

  const ask = async (request?: RepositoryRequest): Promise<RepositoryResponse> => {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${port}/`,
      request && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      },
    );
    return response.json() as Promise<RepositoryResponse>;
  };
  const read = async () => (await ask()).repository!;
  /** Commits these files as they are now, or all there are */
  const commit = async (message: string, only?: string[]) => {
    const { files } = await read();
    return ask({
      commit: { message, files: files.filter(({ file }) => !only || only.includes(file)) },
    });
  };
  const listChanges = async () =>
    Object.fromEntries((await read()).files.map(({ file, change }) => [file, change]));

  async function start(at = "", options = "") {
    root = path.join(directory, at);
    fs.mkdirSync(root, { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: directory });
    for (const [name, value] of [
      ["user.name", "Frodo"],
      ["user.email", "frodo@example.com"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", ".git/hooks"],
    ])
      execFileSync("git", ["config", name, value], { cwd: directory });
    write(
      "featurevisor.config.js",
      `module.exports = { environments: ["staging", "production"], tags: ["all"], ${options} };\n`,
    );
    const handler = createRepositoryHandler({ rootDirectoryPath: root });
    server = http.createServer((request, response) => void handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }

  async function startWithCommit(at = "") {
    await start(at);
    write("features/checkout.yml", FEATURE);
    write("attributes/country.yml", ATTRIBUTE);
    git("add", "--all");
    git("commit", "--quiet", "--message=First");
  }

  beforeEach(() => {
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-repository-")));
  });

  afterEach(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("says nothing of a project that is in none", async () => {
    await start();
    fs.rmSync(path.join(directory, ".git"), { recursive: true, force: true });
    expect(await ask()).toEqual({});
    expect((await ask({ commit: { message: "One", files: [] } })).error?.message).toMatch(
      /not in a Git repository/,
    );
  });

  it("says what each file is, how it changed and what follows", async () => {
    await startWithCommit();
    expect(await read()).toEqual({ branch: "main", files: [], others: [] });

    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 2"));
    write("segments/countries/netherlands.yml", 'conditions: "*"\n');
    write("tests/guest.yml", "checks: []\n");
    remove("attributes/country.yml");
    write("README.md", "Read me\n");
    write("datafiles/all.json", "{}\n");
    const { files, others } = await read();
    expect(others).toEqual(["README.md"]);
    expect(files.map(({ file, change, definition }) => [file, change, definition])).toEqual([
      ["attributes/country.yml", "delete", { kind: "attribute", key: "country" }],
      ["features/checkout.yml", "update", { kind: "feature", key: "checkout" }],
      [
        "segments/countries/netherlands.yml",
        "create",
        { kind: "segment", key: "countries.netherlands" },
      ],
      ["tests/guest.yml", "create", { kind: "scenario", key: "guest" }],
    ]);
    const checkout = files[1];
    expect(checkout.diff).toContain("/rules/production/@everyone\n");
    expect(checkout.diff).toContain("-      percentage: 5\n+      percentage: 2\n");
    expect(checkout.hints.map(({ code }) => code)).toEqual(["rule_percentage_lowered"]);
  });

  it("commits what was chosen and leaves all else as it was, staged or not", async () => {
    await startWithCommit();
    write("package.json", "{}\n");
    write("attributes/country.yml", `${ATTRIBUTE}archived: true\n`);
    git("add", "package.json", "attributes/country.yml");
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("features/new [one] *.yml", FEATURE);

    const { committed, error, repository } = await commit("Roll out\n\nTo more of them", [
      "features/checkout.yml",
      "features/new [one] *.yml",
    ]);
    expect(error).toBeUndefined();
    expect(committed).toBe(git("rev-parse", "HEAD").trim());
    expect(git("log", "-1", "--pretty=%an|%B").trim()).toBe("Frodo|Roll out\n\nTo more of them");
    expect(git("show", "--name-only", "--pretty=", "HEAD").trim().split("\n")).toEqual([
      "features/checkout.yml",
      "features/new [one] *.yml",
    ]);
    expect(repository!.files.map(({ file }) => file)).toEqual(["attributes/country.yml"]);
    expect(status()).toEqual(["M  attributes/country.yml", "A  package.json"]);
  });

  it("commits a file whole, also where only a part of it was staged", async () => {
    await startWithCommit();
    write("attributes/country.yml", "description: Land\ntype: string\n");
    git("add", "attributes/country.yml");
    write("attributes/country.yml", "description: Land\ntype: string\narchived: true\n");
    await commit("Archive country");
    expect(git("show", "HEAD:attributes/country.yml")).toContain("archived: true");
    expect(status()).toEqual([]);
  });

  it("commits the first of a repository, and takes it back", async () => {
    await start();
    write("attributes/country.yml", ATTRIBUTE);
    write("attributes/city.yml", ATTRIBUTE);
    const { committed, repository } = await commit("First", ["attributes/country.yml"]);
    expect(Object.keys(repository!.files)).toHaveLength(2);
    const back = await ask({ undo: committed! });
    expect(back.error).toBeUndefined();
    expect(back.repository!.files).toHaveLength(3);
    expect(status()).toEqual([
      "?? attributes/city.yml",
      "?? attributes/country.yml",
      "?? featurevisor.config.js",
    ]);
  });

  it("knows what was renamed, and commits both sides of it", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE.replace("Checkout", "Payment"));
    remove("features/checkout.yml");
    const { files } = await read();
    expect(files).toEqual([
      expect.objectContaining({
        file: "features/payment.yml",
        from: "features/checkout.yml",
        previousKey: "checkout",
        change: "rename",
      }),
    ]);
    expect(files[0].hints[0].code).toBe("feature_renamed");
    await commit("Rename");
    expect(status()).toEqual([]);
    expect(git("show", "--summary", "--pretty=", "HEAD")).toContain("rename features/{checkout");
  });

  it("leaves nothing behind when a hook refuses, and says why", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    const before = status();
    hook("pre-commit", ["printf '\\033[31mlint\\033[0m: payment needs an owner\\n' >&2", "exit 1"]);
    const { committed, error, repository } = await commit("Add payment");
    expect(committed).toBeUndefined();
    expect(error).toEqual({
      message: expect.stringContaining("Nothing was committed."),
      output: "lint: payment needs an owner",
    });
    expect(repository!.files).toHaveLength(2);
    expect(status()).toEqual(before);
    expect(git("log", "--oneline").trim().split("\n")).toHaveLength(1);
  });

  it("does not wait for what a hook leaves running", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    hook("post-commit", ["sleep 8 &"]);
    const started = Date.now();
    expect((await commit("Add city")).committed).toBeDefined();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("commits nothing that nobody has seen", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    const { files } = await read();
    write("attributes/city.yml", `${ATTRIBUTE}archived: true\n`);
    const { error } = await ask({ commit: { message: "Add city", files } });
    expect(error?.message).toBe(
      "attributes/city.yml changed in the meantime, so nothing was committed. Have another look at it.",
    );
    expect((await ask({ commit: { message: " ", files } })).error?.message).toMatch(/message/);
    expect((await ask({ commit: { message: "None", files: [] } })).error?.message).toMatch(/one/);
    expect(git("log", "--oneline").trim().split("\n")).toHaveLength(1);
  });

  it("waits for a merge to be over, and for a branch", async () => {
    await startWithCommit();
    git("checkout", "--quiet", "-b", "other");
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Land"));
    git("commit", "--quiet", "--all", "--message=Land");
    git("checkout", "--quiet", "main");
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Pays"));
    git("commit", "--quiet", "--all", "--message=Pays");
    expect(() => git("merge", "other")).toThrow();
    expect((await read()).blocked).toBe(
      "Git has conflicts in attributes/country.yml. Settle them first.",
    );
    write("attributes/country.yml", ATTRIBUTE);
    git("add", "--all");
    expect((await read()).blocked).toMatch(/^A merge is not finished/);
    expect((await commit("Merge")).error?.message).toMatch(/^A merge is not finished/);
    git("merge", "--abort");

    git("checkout", "--quiet", "--detach");
    write("attributes/city.yml", ATTRIBUTE);
    const { branch, blocked } = await read();
    expect([branch, blocked]).toEqual([undefined, expect.stringMatching(/^No branch/)]);
  });

  it("takes back the last commit made here while it is only here", async () => {
    await startWithCommit();
    const remote = path.join(directory, "remote.git");
    git("init", "--quiet", "--bare", remote);
    git("remote", "add", "origin", remote);
    git("push", "--quiet", "--set-upstream", "origin", "main");

    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("attributes/city.yml", ATTRIBUTE);
    const before = status();
    const { committed, repository } = await commit("Roll out");
    expect(repository).toMatchObject({ unpushed: 1, files: [] });
    expect((await ask({ undo: committed! })).repository!.files).toHaveLength(2);
    expect(status()).toEqual(before);
    expect((await ask({ undo: git("rev-parse", "HEAD").trim() })).error?.message).toMatch(
      /made here/,
    );

    const { committed: second } = await commit("Roll out", ["attributes/city.yml"]);
    const { committed: third } = await commit("Roll out more");
    expect((await ask({ undo: second! })).error?.message).toMatch(/newer commit/);
    git("push", "--quiet");
    expect((await ask({ undo: third! })).error?.message).toMatch(/pushed/);
  });

  it("knows a project within a repository, reached by a link", async () => {
    await startWithCommit("packages/flags");
    fs.writeFileSync(path.join(directory, "elsewhere.txt"), "");
    const link = path.join(directory, "link");
    fs.symlinkSync(root, link);
    write("attributes/city.yml", ATTRIBUTE);
    write("notes.txt", "");
    const handler = createRepositoryHandler({ rootDirectoryPath: link });
    server.removeAllListeners("request");
    server.on("request", (request, response) => void handler(request, response));
    expect((await read()).others).toEqual(["notes.txt"]);
    expect(await listChanges()).toEqual({ "attributes/city.yml": "create" });
    expect((await commit("Add city")).committed).toBeDefined();
    expect(git("show", "--name-only", "--pretty=", "HEAD").trim()).toBe(
      "packages/flags/attributes/city.yml",
    );
  });

  it("says which set a definition is in", async () => {
    await start("", "sets: true");
    write("sets/dev/features/checkout.yml", FEATURE);
    write("sets/notes.yml", "");
    const { files, others } = await read();
    expect(files.map(({ definition }) => definition)).toEqual([
      undefined,
      { kind: "feature", key: "checkout", set: "dev" },
    ]);
    expect(others).toEqual(["sets/notes.yml"]);
  });

  it("answers only this machine, and only what it knows", async () => {
    await startWithCommit();
    const { port } = server.address() as AddressInfo;
    const post = async (body: string, headers: Record<string, string>) =>
      (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers, body })).status;
    const json = { "Content-Type": "application/json" };
    const undo = JSON.stringify({ undo: "HEAD" });
    expect(await post(undo, { ...json, Origin: "https://example.com" })).toBe(403);
    expect(await post(undo, { "Content-Type": "text/plain" })).toBe(415);
    expect(await post("{}", json)).toBe(400);
    expect(await post('{"commit":{"message":"One","files":["a"]}}', json)).toBe(400);
    expect(await post(undo, json)).toBe(200);
  });
});
